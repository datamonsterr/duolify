#!/usr/bin/env bash
# E10-06: eval_run_completed must reach PostHog from live CI evals; the draft mock run stays offline.
set -euo pipefail
cd "$(dirname "$0")/../.."
wf=.github/workflows
fail() { echo "eval-analytics-wiring: $*" >&2; exit 1; }

# Print the env/secrets lines of the step or job block that starts at the first line matching $2.
block() { awk -v pat="$2" 'f && /^      - name:|^  [a-z-]+:$/ {exit} $0 ~ pat {f=1} f' "$1"; }

for key in POSTHOG_API_KEY POSTHOG_HOST; do
  grep -Eq "^      $key:$" "$wf/_checks.yml" || fail "_checks.yml workflow_call secrets lack $key"
  for caller in nightly pr-ready; do
    grep -q "$key: \${{ secrets.$key }}" "$wf/$caller.yml" || fail "$caller.yml does not pass $key"
  done
  block "$wf/_checks.yml" 'name: mise run engine:eval-live' | grep -q "$key: \${{ secrets.$key }}" \
    || fail "engine-eval-live step does not set $key"
  block "$wf/promotion-evidence.yml" 'name: mise run engine:eval-golden' | grep -q "$key: \${{ secrets.$key }}" \
    || fail "promotion-evidence eval step does not set $key"
done
for f in _checks promotion-evidence; do
  block "$wf/$f.yml" 'name: mise run engine:eval-(live|golden)' | grep -q 'APP_VERSION:' || fail "$f eval step lacks APP_VERSION"
done
# Draft mock stays free and offline: no analytics credentials.
if grep -q POSTHOG "$wf/pr-draft.yml"; then fail "pr-draft.yml must not receive PostHog secrets"; fi
echo ok
