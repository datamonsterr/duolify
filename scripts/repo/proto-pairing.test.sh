#!/usr/bin/env bash
set -euo pipefail
gate=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/proto-pairing.sh
# Never let a caller's git environment (hooks) point the fixture at the real repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
g() { git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
commit() {
  for file in "$@"; do
    mkdir -p "$repo/$(dirname "$file")"
    echo change >>"$repo/$file"
  done
  g add -A
  g commit -qm change
}

g init -q -b main
commit README
g checkout -qb feature

commit proto/a.proto services/api/a.go engine/a.rs
BASE_REF=main bash "$gate" "$repo" >/dev/null

g checkout -qb unpaired main
commit proto/a.proto services/api/a.go
if BASE_REF=main bash "$gate" "$repo" 2>/dev/null; then
  echo 'should fail when engine/ is untouched' >&2
  exit 1
fi

out=$(BASE_REF=no-such-ref bash "$gate" "$repo")
[[ $out == *skipped* ]] || { echo 'a missing base ref should skip' >&2; exit 1; }
g checkout -q main
out=$(BASE_REF=main bash "$gate" "$repo")
[[ $out == *skipped* ]] || { echo 'main should skip' >&2; exit 1; }
echo 'proto-pairing tests: ok'
