#!/usr/bin/env bash
set -euo pipefail
gate=$(dirname "${BASH_SOURCE[0]}")/pr-title.sh

PR_TITLE='feat(api): add streak freeze' bash "$gate" >/dev/null
out=$(PR_TITLE='' bash "$gate")
[[ $out == *skipped* ]] || { echo 'unset PR_TITLE should skip' >&2; exit 1; }
if PR_TITLE='Add streak freeze' bash "$gate" 2>/dev/null; then
  echo 'should reject a non-conventional title' >&2
  exit 1
fi
echo 'pr-title tests: ok'
