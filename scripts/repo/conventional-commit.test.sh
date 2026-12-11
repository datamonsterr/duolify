#!/usr/bin/env bash
# Tests the shared rule through the commit-msg hook.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
hook=$here/../../infra/hooks/commit-msg.sh
msg=$(mktemp)
trap 'rm -f "$msg"' EXIT

for subject in 'ci(repo): add gates' 'feat!: drop v1' 'Merge branch main'; do
  echo "$subject" >"$msg"
  bash "$hook" "$msg" || { echo "should accept: $subject" >&2; exit 1; }
done
for subject in 'added gates' 'feature: x' 'fix:missing space'; do
  echo "$subject" >"$msg"
  if bash "$hook" "$msg" 2>/dev/null; then echo "should reject: $subject" >&2; exit 1; fi
done
echo 'conventional-commit tests: ok'
