# Self-hosted stack

One command runs the whole production-shaped stack on any Linux machine with Docker.
It is the base for the Hetzner VM deployment in [ADR 0014](../adr/0014-infrastructure-cost-migration.md).

| Service                             | Role                                                                                           | Published                 |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------- |
| `proxy`                             | Caddy: web client on `/`, API on `/v1` (SSE unbuffered), HTTPS when `SITE_ADDRESS` is a domain | `HTTP_PORT`, `HTTPS_PORT` |
| `api`, `worker`                     | Go API and River jobs (encrypted nightly backup at 02:00 UTC and on start)                     | no                        |
| `engine`                            | Rust engine, mock providers by default                                                         | no                        |
| `postgres`, `redis`, `objectstore`  | Postgres 18.6, Redis 8.4, RustFS with versioned `duolify` and `duolify-backups` buckets        | no                        |
| `s3-init`, `backup-init`, `migrate` | One-shot: buckets, scoped RustFS identities, Goose + River migrations                          | no                        |

Files: `infra/deploy/compose.yml` (self-contained; it does not extend the dev `docker-compose.yml`),
`infra/deploy/Caddyfile`, `infra/deploy/.env.example`, `infra/deploy/selfhost.sh`.
Data lives in the named volumes of the Compose project `duolify-selfhost`.

## Prerequisites

Docker Engine with Compose v2.24+, `bash`, `curl`, and a clone of this repository.
`mise` is optional: every `mise run infra:selfhost-*` task is a thin wrapper around `bash infra/deploy/selfhost.sh <command>`.
Building images needs about 10 GB of free disk; pulling them needs about 2 GB.

## First run

```sh
bash infra/deploy/selfhost.sh init      # creates infra/deploy/.env with random secrets
$EDITOR infra/deploy/.env               # optional: ports, domain, providers
mise run infra:selfhost-up              # build (IMAGE_TAG=local) or pull, start, wait for health
mise run infra:selfhost-smoke
```

Open `PUBLIC_ORIGIN` (default `http://localhost`). The stack needs no external credentials:
`DUOLIFY_ENV=development` writes sign-in codes to the API log (`mise run infra:selfhost-logs api`), the engine uses mock providers, and analytics are off.
The first `up` also writes the backup age identity to `infra/deploy/secrets/backup-age-identity.txt`.

Settings to review in `infra/deploy/.env`:

- **Local test on busy ports:** `BIND_ADDRESS=127.0.0.1`, `HTTP_PORT=8088`, `PUBLIC_ORIGIN=http://localhost:8088`.
- **Public server:** `SITE_ADDRESS=learn.example.com`, `PUBLIC_ORIGIN=https://learn.example.com`, default ports 80/443. Point DNS at the host first, and Caddy obtains the certificate.
- **Real users:** `DUOLIFY_ENV=production`, `RESEND_API_KEY`, `AUTH_MAIL_FROM` and live AI: the engine refuses mock providers when `DUOLIFY_ENV` is `staging` or `production`.
- **Live AI:** `ENGINE_PROVIDER_MODE=live` with `ZAI_API_KEY` (LLM text tasks on Z.ai, the default `LLM_PROVIDER=zai`) and `OPENROUTER_API_KEY` (voice transcription, or every text task with `LLM_PROVIDER=openrouter`). Give the API and the engine the same `LLM_PROVIDER` (ADR 0030).

`PUBLIC_ORIGIN` must match the browser URL exactly. The API rejects other origins.

## Day-to-day

| Task              | Command                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| Start / upgrade   | `mise run infra:selfhost-up`                                                                         |
| Stop (keeps data) | `mise run infra:selfhost-down`                                                                       |
| Logs              | `mise run infra:selfhost-logs [service...]`                                                          |
| Health check      | `mise run infra:selfhost-smoke`                                                                      |
| Back up now       | `mise run infra:selfhost-backup`                                                                     |
| Restore drill     | `mise run infra:selfhost-restore-drill`                                                              |
| Anything else     | `bash infra/deploy/selfhost.sh compose <args>` (for example `ps` or `exec postgres psql -U duolify`) |

Always go through `selfhost.sh`. It pins the project, the compose file and the env file, and it hides variables from your shell and the dev `.env` that mise loads.

**Upgrade:** `git pull` and run `mise run infra:selfhost-up`. This rebuilds the images, runs `migrate` and recreates any changed services.
To use CI images instead, set `IMAGE_REGISTRY=ghcr.io/datamonsterr/duolify` and `IMAGE_TAG=sha-<main commit>`. CI publishes `api`, `worker`, `backup-init`, `engine` and `web` on every push to `main`.
If the packages are private, run `docker login ghcr.io` first.

## Backup and restore

- The worker writes `duolify-backups/YYYY-MM-DD/schema-<n>.dump.age` (age-encrypted `pg_dump`) every night and on start.
  It also writes encrypted copies of lesson assets. Both buckets are versioned. See [infra/backup/README.md](../../infra/backup/README.md).
- `infra:selfhost-backup` makes sure today's dump exists. If it is missing, the command restarts the worker and waits for it.
- `infra:selfhost-restore-drill` downloads the newest dump with the read-only restorer identity and decrypts it with the age identity.
  It restores the dump into a throwaway Postgres container with no network, then checks the migrations and the credit ledger.
  The plaintext exists only in a pipe and in that container.
- With the plain stack, backups are on the same disk. The production overlay (below) ships them, the WAL archive and the DR copy off-site.
  Keep the age identity separate from the backups.
- Expiry of old backups (`cmd/backup-expire`) does not run here yet. Daily dumps accumulate until you delete them.

**Restoring into a fresh stack:** run `up` on the new machine with the copied `.env`. Then load a decrypted dump:

```sh
bash infra/deploy/selfhost.sh compose stop api worker
age -d -i backup-age-identity.txt dump.age | bash infra/deploy/selfhost.sh compose exec -T postgres pg_restore --clean --if-exists -U duolify -d duolify
bash infra/deploy/selfhost.sh compose start api worker
```

## Production overlay (hel1)

`infra/deploy/compose.prod.yml` stacks on `compose.yml` for the Hetzner VM ([ADR 0014](../adr/0014-infrastructure-cost-migration.md)). Use it with `SELFHOST_OVERLAY=infra/deploy/compose.prod.yml` (the CI tasks and `deploy.sh` set it).
Seed the env file with `SELFHOST_ENV_TEMPLATE=infra/deploy/.env.prod.example bash infra/deploy/selfhost.sh init`.

- **Services:** API x2, worker, Engine (private only), Redis, Postgres 18, `walship`, node-exporter and Prometheus. No pooler: the API and worker connect to Postgres directly.
- **Object storage from env:** `S3_*` is the application bucket and `BACKUP_S3_*` the backup bucket, both generic S3: in production Cloudflare R2 (`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`, path-style addressing; `S3_ADDRESSING_STYLE=virtual` switches walship). `BACKUP_LOCATION` must differ from `PRIMARY_LOCATION` (`hel1`) and the backup bucket must differ from the app bucket. R2 has no bucket versioning: `BACKUP_S3_VERSIONING=none`. RustFS and the scoped-identity initializers only run with `COMPOSE_PROFILES=local-s3` (CI, local tests).
- **WAL archiving (7-day PITR):** Postgres copies each finished WAL segment to a spool volume (`archive_mode=on`, `archive_command`, `archive_timeout=300`). `walship` gzips and age-encrypts it and uploads it to `wal/` in the backup bucket, then removes it. It also uploads an encrypted `pg_basebackup` to `base/<UTC time>/` nightly at 03:00 UTC (an hour after the worker's 02:00 database dump, so the two heavy jobs never overlap). The scoped writer cannot delete: retention is a bucket lifecycle applied with an admin key (`mise run infra:backup-lifecycle`: `base/` 9 days, `wal/` 10 days, noncurrent versions 1 day when versioned) and checked by `mise run infra:backup-preflight`. WAL is copied into the spool by `archive-wal.sh` (fsync of file and directory, never overwrites, identical re-archive is success) and `walship` refuses to replace a segment in the bucket that holds different content. Nightly jobs stamp success only after every step succeeded.
- **Nightly DR copy:** `walship dr-copy` copies new or changed objects of the application bucket to `dr/lesson-assets/` in the backup bucket. It never deletes, so a source delete does not remove the copy; on a versioned bucket every overwritten version also survives, on R2 (no versioning) an overwritten source object replaces its copy.
- **PITR drill:** `bash infra/deploy/selfhost.sh pitr-drill '2026-11-21 10:00:00+00'` restores the newest base backup before that time plus the WAL archive into a throwaway Postgres and prints the result. It uses the age identity from `infra/deploy/secrets/`.
- **Alerts** (`infra/observability/alerts.yml`, evaluated by the overlay's Prometheus): `DuolifyDiskLow`, `DuolifyWALArchiveFailing`, `DuolifyWALSpoolBacklog` (WAL lag), `DuolifyBackupStale`, `DuolifyNoRecentBaseInBucket`, `DuolifyBucketUsageHigh`, `DuolifyDRCopyStale`, plus `absent()` rules (`DuolifyBaseBackupMissing`, `DuolifyDRCopyMissing`, `DuolifyWalshipMetricsMissing`) for a metric that was never written. There is no replica, so there is no replication-lag alert. Rules are unit-tested with promtool (`alerts.test.yml`). Prometheus has no notifier yet: add Alertmanager (or Grafana contact points) before relying on them.
- **Checks:** `mise run infra:deploy-plan` rejects a public Engine port, a pooler, a missing backup env, a missing DR job, a backup endpoint in the primary location, a backup key equal to the app key, a missing or malformed age recipient, a localhost lesson-asset origin or an http edge on staging/production, left-over template placeholders, memory limits over the 4 GB budget and database pools over `max_connections`. `deploy.sh` runs it against `.env` before it pulls anything. `infra:overlay-e2e`, `-pitr`, `-redis` and `-dr` run the stack tests on local RustFS.
  The plan also rejects unknown text providers and requires the selected provider's key in live mode (`ZAI_API_KEY` by default, `OPENROUTER_API_KEY` for OpenRouter).
- **Deploy:** `.github/workflows/deploy-vm.yml` runs after `pr-ready` (which runs `ci-ok` and publishes the GHCR images) and calls `mise run infra:deploy-vm`: it copies `infra/` to the VM, then `deploy.sh sha-<commit> api=<repo>@sha256:… worker=… engine=… web=… backup-init=…` pulls exactly those digests (the digests the image build pushed for that commit, passed from the `pr-ready` run's `digest-<image>` artifacts; a reference without a digest is refused), runs `/api migrate`, and restarts the Engine, each API instance one at a time, the worker and the proxy. The job skips itself (green, via `mise run ci:require-secrets`) unless `HCLOUD_TOKEN`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS` exist, and then (`mise run infra:find-vm`, a read-only Hetzner API lookup) unless a server named `duolify-<environment>` exists; its address comes from that lookup, so there is no `DEPLOY_HOST` secret. Cloudflare (`CLOUDFLARE_*`) and R2 (`R2_*`) repo secrets are not used by this job: DNS, the zone and the bucket keys are owner setup on the VM `.env`.
- **Hardening:** see [hardening.md](hardening.md).

## Move to another machine

1. On the old machine, run `mise run infra:selfhost-down`. Copy `infra/deploy/.env` and `infra/deploy/secrets/` over a secure channel.
2. Copy the data. Use either option:
   - **Copy the volumes.** On both machines, the volumes are `duolify-selfhost_postgres-data`, `_objectstore-data` and `_caddy-data`.
     For example: `docker run --rm -v duolify-selfhost_postgres-data:/v -v "$PWD":/b alpine tar czf /b/pg.tgz -C /v .`, and the reverse on the new host.
   - **Restore from a backup.** Follow the steps in the previous section. Postgres is the source of truth, and Redis rebuilds itself.
3. On the new machine, clone the repository, put the files back, and run `mise run infra:selfhost-up` and then `mise run infra:selfhost-smoke`.
   If the domain changed, update `SITE_ADDRESS` and `PUBLIC_ORIGIN`. Do not change `LESSON_ASSET_ORIGIN`.

The secrets in `.env` must match the volumes they were created with. The RustFS identities are refreshed on every start, but the Postgres password is fixed when its volume is created.

## Security headers

The proxy sets the web client headers (HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, a Content-Security-Policy) from `infra/deploy/security-headers.caddy`; the API sets its own. Values and reasons: [ADR 0022](../adr/0022-security-headers-and-csp.md). `selfhost.sh smoke` checks them after every deploy. The CSP origins come from `.env`: `LESSON_ASSET_ORIGIN`, `POSTHOG_HOST`, `CLERK_PUBLISHABLE_KEY` (the proxy derives the Clerk origin) and optionally `API_ORIGIN`. Changing one means restarting the proxy.

### Asset origin (owner setup, Cloudflare in front of R2)

The lesson asset origin (`LESSON_ASSET_ORIGIN`, the custom domain of the application bucket) is not served by Caddy, so set these on it in Cloudflare. Slides run in an opaque-origin sandbox, so their requests to this host are cross-origin with `Origin: null`. This repository does not call the Cloudflare API; configure it by hand.

| Header                         | Value                                                 | Why                                                                                                                          |
| ------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Strict-Transport-Security`    | `max-age=31536000; includeSubDomains`                 | Zone setting SSL/TLS > Edge Certificates > HSTS, or the rule below. Use one of them, not both                                |
| `X-Content-Type-Options`       | `nosniff`                                             | An object served with the wrong type is never run as script                                                                  |
| `Referrer-Policy`              | `no-referrer`                                         | Slides leak nothing about the app                                                                                            |
| `Cross-Origin-Resource-Policy` | `cross-origin`                                        | The embedding frame is cross-origin; `same-origin` or `same-site` would block every asset                                    |
| `Content-Security-Policy`      | `default-src 'none'; frame-ancestors 'none'; sandbox` | If someone opens an object (an SVG, say) directly, it cannot run script. Does not affect use as image, font, audio or script |
| `Access-Control-Allow-Origin`  | `*` for GET and HEAD, no credentials                  | Slides `fetch` assets and load fonts; the request origin is `null`. In R2: bucket > Settings > CORS policy                   |

How: Cloudflare dashboard > the zone > Rules > Transform Rules > Modify Response Header > Create rule, "Hostname equals the asset host" (the rule matches the host, not a path), then "Set static" for each header above except `Access-Control-Allow-Origin`, which is the bucket's CORS policy. Verify with `curl -sI https://<asset host>/<any object>`. If a header is missing a slide may still play, but a wrong `Cross-Origin-Resource-Policy` or CORS policy shows as a blocked request in the browser console.

### Landing page media

The landing page video (`landing.mp4`, `landing.webm`) is not in git and not in the Tauri bundle. It lives in the application bucket under `landing/<version>/` and is read from the asset origin above (`media-src` already allows it). The poster (`landing-poster-960.webp`) and captions (`landing.en.vtt`) are small and ship in `apps/client/public/landing`.

1. Upload by hand (an outward action; never from CI), with `S3_*` set for the target: `mise run infra:landing-media-upload <dir> v1`. It sets the content types and `Cache-Control: public, max-age=31536000, immutable`; new media means a new version.
2. Build the web client with `VITE_LANDING_MEDIA_BASE=$LESSON_ASSET_ORIGIN/landing/v1`: the `web` Dockerfile has the build arg, compose passes it from `.env`, and `pr-ready` passes the `LANDING_MEDIA_BASE` repository variable. Without it the landing shows the poster and no player.

## Troubleshooting

- **`missing infra/deploy/.env`:** run `bash infra/deploy/selfhost.sh init`.
- **Port already in use:** change `HTTP_PORT` and `HTTPS_PORT`, or set `BIND_ADDRESS` to a single interface.
- **`origin not allowed` (403) in the browser:** set `PUBLIC_ORIGIN` to the exact URL in the address bar, then run `up`.
- **A service is unhealthy:** run `bash infra/deploy/selfhost.sh compose ps` and then `mise run infra:selfhost-logs <service>`.
  The worker fails fast on a missing `BACKUP_AGE_RECIPIENT`.
- **HTTPS certificate not issued:** DNS must resolve to this host, and ports 80 and 443 must be reachable from the internet.
  Check the logs with `mise run infra:selfhost-logs proxy`.
- **Reset everything (deletes all data):** `bash infra/deploy/selfhost.sh compose down --volumes`.
