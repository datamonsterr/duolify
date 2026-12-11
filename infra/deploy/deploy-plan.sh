#!/usr/bin/env bash
# Static validation of the production overlay; starts nothing. Usage: deploy-plan.sh [DIR]
# DIR (default: this directory) holds compose.yml, compose.prod.yml, env (default .env.prod.example)
# and alerts.yml (default ../observability/alerts.yml). Exits 1 listing every violated rule.
#
# Limits (this is a static lint of the rendered Compose config, not a security boundary):
#  - Port rules read `ports` after Compose normalises short and long syntax; they do not see
#    `expose`, host networking via other means, or anything started outside this project.
#  - The pooler rule matches service name/image against known pooler products and requires the
#    DATABASE_URL of api/worker/migrate to target postgres:5432; a pooler behind another name,
#    or a different DSN key, is not detected.
#  - Location rules compare PRIMARY_LOCATION/BACKUP_LOCATION and the endpoint host prefix as strings,
#    and require different app and backup buckets; they cannot know where a custom endpoint really is.
#  - Environment rules read the env file only (not variables exported by the caller). The checked-in
#    template (.env.prod.example, used when DIR has no `env`) may keep its placeholders; a real env file
#    may not. deploy.sh runs this against infra/deploy/.env before it pulls or migrates anything.
#  - The memory rule sums the rendered limits of the services that run on the VM (no profile), times
#    replicas, against DEPLOY_MEMORY_BUDGET_MB (default 3584 MiB of a 4 GB VM); it cannot see real use.
#  - Alert rules are checked by name and by the absent() expression text, not by behaviour;
#    infra/observability/alerts.test.yml (promtool) covers behaviour.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
dir=${1:-$here}
env_file=${DEPLOY_PLAN_ENV:-$dir/env}
template=0
if [[ ! -f $env_file ]]; then env_file=$dir/.env.prod.example; template=1; fi
alerts=$dir/alerts.yml
[[ -f $alerts ]] || alerts=$here/../observability/alerts.yml

problems=()
bad() { problems+=("$*"); }
setting() { sed -n "s/^$1=//p" "$env_file" | tail -n 1; }

# 3. Backup environment is complete, and the backup endpoint is outside the primary location.
for key in PRIMARY_LOCATION BACKUP_LOCATION S3_ENDPOINT S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY BACKUP_AGE_RECIPIENT; do
  if [[ -z $(setting "$key") ]]; then bad "missing $key in $(basename "$env_file")"; fi
done
primary=$(setting PRIMARY_LOCATION)
backup=$(setting BACKUP_LOCATION)
endpoint_host=$(setting BACKUP_S3_ENDPOINT | sed -e 's#^[a-z]*://##' -e 's#[/:].*##')
if [[ -n $primary && $backup == "$primary" ]]; then bad "BACKUP_LOCATION ($backup) equals PRIMARY_LOCATION; backups must leave the primary site"; fi
if [[ -n $primary && $endpoint_host == "$primary".* ]]; then bad "BACKUP_S3_ENDPOINT ($endpoint_host) is in the primary location $primary"; fi
if [[ -n $(setting S3_BUCKET) && $(setting S3_BUCKET) == "$(setting BACKUP_S3_BUCKET)" && $(setting S3_ENDPOINT) == "$(setting BACKUP_S3_ENDPOINT)" ]]; then bad "BACKUP_S3_BUCKET is the application bucket (S3_BUCKET) on the same endpoint; backups need their own bucket"; fi
for key in S3_REGION BACKUP_S3_REGION; do
  if [[ -z $(setting "$key") ]]; then bad "missing $key (use auto for Cloudflare R2)"; fi
done

# Explicitly declare application bucket versioning so erasure cannot silently leave versions.
app_versioning=$(setting S3_VERSIONING)
if [[ $app_versioning != enabled && $app_versioning != none ]]; then bad "S3_VERSIONING must be enabled for a versioned bucket or none for R2"; fi

# 3b. Settings the API or Caddy would only reject after images were pulled and the database migrated.
# The API refuses to start when the backup writer reuses the application key (backup.Load).
app_key=$(setting S3_ACCESS_KEY_ID); app_key=${app_key:-duolify-app}
backup_key=$(setting BACKUP_S3_ACCESS_KEY_ID); backup_key=${backup_key:-duolify-backup-writer}
if [[ $app_key == "$backup_key" ]]; then bad "BACKUP_S3_ACCESS_KEY_ID equals S3_ACCESS_KEY_ID; the API refuses to start unless the backup writer uses separate credentials (create a second token scoped to the backup bucket)"; fi

# deploy.sh never generates the backup key pair: the public age recipient must already be here.
# age recipients are bech32: legacy X25519 ("age1" + 58 chars = 62) or post-quantum hybrid
# ML-KEM-768+X25519 ("age1pq1" + 1952 chars = 1959; length checked separately for POSIX RE_DUP_MAX portability).
recipient=$(setting BACKUP_AGE_RECIPIENT)
if [[ -n $recipient && ! ($template == 1 && $recipient == GENERATED) ]]; then
  if [[ ! $recipient =~ ^age1[02-9ac-hj-np-z]{58}$ ]] && ! { [[ $recipient =~ ^age1pq1[02-9ac-hj-np-z]+$ ]] && ((${#recipient} == 1959)); }; then
    bad "BACKUP_AGE_RECIPIENT is not an age recipient (age1... or age1pq1...); generate the key pair once with age-keygen, keep the identity off the VM and put the public key in the env file (docs/infra/staging.md)"
  fi
fi

runtime_env=$(setting DUOLIFY_ENV); runtime_env=${runtime_env:-development}
if [[ $runtime_env == staging || $runtime_env == production ]]; then
  # The lesson iframe CSP allows network only to this origin, and it is baked into stored lesson HTML.
  asset_origin=$(setting LESSON_ASSET_ORIGIN); asset_origin=${asset_origin:-http://localhost:9000}
  if [[ ! $asset_origin =~ ^https://[^/?#@\ ]+$ || $asset_origin =~ ^https://(localhost|127(\.[0-9]+)*|\[::1\]|0\.0\.0\.0)([:/]|$) ]]; then
    bad "LESSON_ASSET_ORIGIN '$asset_origin' must be a public https origin (scheme://host, no path) on $runtime_env; the lesson iframe CSP only allows that origin, so localhost breaks every slide (R2 layout: the public custom domain of the application bucket, e.g. https://assets.duolify.online)"
  fi
  public_origin=$(setting PUBLIC_ORIGIN)
  if [[ ! $public_origin =~ ^https://[^/?#@\ ]+$ ]]; then bad "PUBLIC_ORIGIN '$public_origin' must be the https origin of the web client (scheme://host, no path) on $runtime_env; it is the API's CORS and cookie-mode allowlist"; fi
  site=$(setting SITE_ADDRESS)
  if [[ -z $site || $site == :* || $site == http://* ]]; then bad "SITE_ADDRESS '${site}' must name the served host(s) with automatic HTTPS on $runtime_env (not empty, ':80' or http://)"; fi
fi

# A filled environment file keeps no placeholder from the template.
if ((template == 0)); then
  placeholders=$(grep -nE '^[A-Z0-9_]+=(GENERATED|CHANGE_ME[A-Z_]*)$|^[A-Z0-9_]+=.*ACCOUNT_ID' "$env_file" | cut -d: -f1 | tr '\n' ' ' || true)
  if [[ -n $placeholders ]]; then bad "template placeholders left in $(basename "$env_file") (GENERATED, CHANGE_ME, ACCOUNT_ID) on lines: $placeholders"; fi
fi

# Let Compose parse the provider settings from the env file without caller overrides.
config=$(env -u ENGINE_PROVIDER_MODE -u LLM_PROVIDER -u ZAI_API_KEY -u OPENROUTER_API_KEY \
  docker compose --project-directory "$dir" --file "$dir/compose.yml" --file "$dir/compose.prod.yml" \
  --env-file "$env_file" --profile '*' config --format json) || { bad "compose config failed (a required variable is unset or the files are invalid; see above)"; config=''; }
if [[ -z $config ]]; then # nothing below can be checked without the rendered config
  printf 'deploy-plan: %s\n' "${problems[@]}" >&2
  exit 1
fi

# The Engine trims the text provider name, defaults to Z.ai, and requires a key only in live mode.
provider=$(jq -r '.services.engine.environment.LLM_PROVIDER // "" | gsub("^\\s+|\\s+$"; ""; "s") | ascii_downcase' <<<"$config")
case $provider in
  "" | zai) provider_key=ZAI_API_KEY ;;
  openrouter) provider_key=OPENROUTER_API_KEY ;;
  *) provider_key=; bad "unknown LLM_PROVIDER in $(basename "$env_file") (expected zai or openrouter)" ;;
esac
if [[ -n $provider_key ]] && jq -e '.services.engine.environment.ENGINE_PROVIDER_MODE == "live"' <<<"$config" >/dev/null &&
  ! jq -e --arg key "$provider_key" '.services.engine.environment[$key] // "" | test("\\S")' <<<"$config" >/dev/null; then
  bad "$provider_key missing or empty in $(basename "$env_file")"
fi

# The API owns generated-object deletion and must actually receive both application credentials.
for key in S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
  if [[ -z $(jq -r --arg key "$key" '.services.api.environment[$key] // ""' <<<"$config") ]]; then bad "API missing $key required for object erasure"; fi
done

# 0. No service may share the host network namespace (it would bypass every port rule below).
hostnet=$(jq -r '.services | to_entries[] | select(.value.network_mode == "host") | .key' <<<"$config")
if [[ -n $hostnet ]]; then bad "services use network_mode: host (bypasses port isolation): $(tr '\n' ' ' <<<"$hostnet")"; fi

# 1. The Engine is never public: no published port on it, and only the proxy publishes any.
if [[ $(jq '.services.engine.ports // [] | length' <<<"$config") != 0 ]]; then bad "ENGINE publishes a host port; the engine must stay private"; fi
exposed=$(jq -r '.services | to_entries[] | select(.key != "proxy" and (.value.ports // [] | length) > 0) | .key' <<<"$config")
if [[ -n $exposed ]]; then bad "services publish host ports besides the proxy: $(tr '\n' ' ' <<<"$exposed")"; fi

# 2. Direct Postgres connections: no pooler service, and the DB URL goes to postgres:5432.
if jq -e '.services | to_entries[] | select(.key + (.value.image // "") | test("pgbouncer|pgcat|odyssey|supavisor|pgpool"; "i"))' <<<"$config" >/dev/null; then
  bad "a transaction pooler service is defined; the API and worker need direct Postgres sessions (advisory locks, River)"
fi
for svc in api worker migrate; do
  url=$(jq -r ".services.$svc.environment.DATABASE_URL // empty" <<<"$config")
  if [[ $url != *@postgres:5432/* ]]; then bad "pooler or non-direct DATABASE_URL for $svc: must target postgres:5432 directly"; fi
done

# 4. WAL archiving and the DR copy are wired.
if ! jq -e '.services.postgres.command | join(" ") | test("archive_mode=on") and test("archive_command=")' <<<"$config" >/dev/null; then bad "postgres has no WAL archiving (archive_mode/archive_command)"; fi
jobs=$(jq -r '.services.walship.environment.WALSHIP_JOBS // ""' <<<"$config")
for job in ship base dr-copy; do
  if [[ ,$jobs, != *",$job,"* ]]; then bad "walship job $job missing from WALSHIP_JOBS ('$jobs'); the nightly DR copy needs ship,base,dr-copy"; fi
done

# 5. Alerts cover disk, WAL, backup and DR age (and their absence), bucket usage.
for name in DuolifyDiskLow DuolifyWALArchiveFailing DuolifyWALSpoolBacklog DuolifyBackupStale DuolifyBucketUsageHigh DuolifyDRCopyStale DuolifyBaseBackupMissing DuolifyNoRecentBaseInBucket DuolifyDRCopyMissing DuolifyWalshipMetricsMissing; do
  if ! grep -q "alert: $name\$" "$alerts"; then bad "alert $name missing from $(basename "$alerts")"; fi
done

# A never-written metric must fire too: time() - x is empty when x is absent.
for metric in duolify_base_last_success_timestamp_seconds duolify_dr_last_success_timestamp_seconds duolify_wal_spool_oldest_age_seconds; do
  if ! grep -q "absent($metric)" "$alerts"; then bad "no absent($metric) rule in $(basename "$alerts"); a never-written metric would not alert"; fi
done
# There is no replica in this stack: a replication-lag alert could never fire and only hides gaps.
if grep -q 'alert: DuolifyReplicationLag' "$alerts"; then bad "DuolifyReplicationLag alert present (DuolifyReplicationLag); this stack has no replica, remove it"; fi

# 6. The 4 GB VM: limits of the services that run there (no profile) stay under the budget.
budget=${DEPLOY_MEMORY_BUDGET_MB:-3584}
total=$(jq '[.services | to_entries[] | select(.value.profiles == null) | (.value.deploy.resources.limits.memory // "0" | tonumber) * (.value.deploy.replicas // 1)] | add / 1048576 | floor' <<<"$config")
if ((total > budget)); then bad "memory limits of the VM services add up to ${total} MiB, over the ${budget} MiB budget (a 4 GB VM needs room for the OS and page cache); lower POSTGRES_MEMORY or the service limits"; fi

# 7. Connections: every pool of every process, with one extra API replica during a rolling restart and
# 8 for the reserved superuser slots, walship and an operator, must fit under max_connections.
max_conn=$(jq -r '.services.postgres.command | join(" ")' <<<"$config" | sed -n 's/.*max_connections=\([0-9]*\).*/\1/p')
api_pool=$(jq -r '.services.api.environment.DB_POOL_MAX_CONNS // "0"' <<<"$config")
worker_pool=$(jq -r '.services.worker.environment.DB_POOL_MAX_CONNS // "0"' <<<"$config")
replicas=$(jq -r '.services.api.deploy.replicas // 1' <<<"$config")
if [[ -z $max_conn ]]; then bad "postgres sets no max_connections; size it for the API and worker pools"
elif [[ $api_pool == 0 || $worker_pool == 0 ]]; then bad "api or worker has no DB_POOL_MAX_CONNS; the pgx default (max(4, CPUs)) is not sized for this box"
else
  peak=$(((replicas + 1) * api_pool + worker_pool + 8))
  if ((peak > max_conn)); then bad "database pools need up to $peak connections ((${replicas}+1) API x $api_pool + worker $worker_pool + 8) but postgres max_connections is $max_conn"; fi
fi

# 8. Graceful drain: a container's stop_grace_period must outlast its drain timeout (plus a margin for the
# post-drain cleanup), or `docker stop` SIGKILLs in-flight previews, lesson generations and tutor streams.
# secs: Go duration ("2m0s", "90s", "1h2m3s") or bare seconds -> whole seconds.
secs() {
  local v=$1 total=0
  [[ $v =~ ^[0-9]+$ ]] && { echo "$v"; return; }
  [[ $v =~ ^([0-9]+h)?([0-9]+m)?([0-9]+(\.[0-9]+)?s)?$ && -n $v ]] || { echo 0; return; }
  [[ $v =~ ([0-9]+)h ]] && total=$((total + BASH_REMATCH[1] * 3600))
  [[ $v =~ ([0-9]+)m ]] && total=$((total + BASH_REMATCH[1] * 60))
  [[ $v =~ ([0-9]+)(\.[0-9]+)?s ]] && total=$((total + BASH_REMATCH[1]))
  echo "$total"
}
for pair in api:API_DRAIN_TIMEOUT:90s worker:WORKER_DRAIN_TIMEOUT:90s engine:ENGINE_DRAIN_TIMEOUT_SECS:90; do
  IFS=: read -r svc key default <<<"$pair"
  grace=$(secs "$(jq -r --arg s "$svc" '.services[$s].stop_grace_period // "10s"' <<<"$config")")
  drain=$(secs "$(jq -r --arg s "$svc" --arg k "$key" --arg d "$default" '.services[$s].environment[$k] // $d' <<<"$config")")
  if ((grace < drain + 15)); then bad "$svc stop_grace_period is ${grace}s but its drain timeout ($key) is ${drain}s; the grace period must be at least 15 s longer or in-flight work is killed on deploy"; fi
done

if ((${#problems[@]} > 0)); then
  printf 'deploy-plan: %s\n' "${problems[@]}" >&2
  exit 1
fi
echo "deploy-plan: ok"
