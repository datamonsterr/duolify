#!/usr/bin/env bash
# A change under proto/ must come with changes in both services/api/ and engine/ (AGENTS.md "Rules").
# Compares the working tree with the merge base of $BASE_REF (default origin/main).
# Usage: proto-pairing.sh [root]
set -euo pipefail
root=${1:-$(dirname "${BASH_SOURCE[0]}")/../..}
base_ref=${BASE_REF:-origin/main}

skip() {
  echo "repo:proto-pairing: skipped, $1"
  exit 0
}

[[ $(git -C "$root" branch --show-current) != main ]] || skip 'on main'
git -C "$root" rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null || skip "base ref $base_ref is not available"
base=$(git -C "$root" merge-base "$base_ref" HEAD) || skip "no merge base with $base_ref (shallow clone?)"
changed=$(git -C "$root" diff --name-only --no-renames "$base" --)

if ! grep -q '^proto/' <<<"$changed"; then
  echo 'repo:proto-pairing: ok (proto/ unchanged)'
  exit 0
fi
missing=()
for area in services/api engine; do
  grep -q "^$area/" <<<"$changed" || missing+=("$area/")
done
if ((${#missing[@]})); then
  echo "repo:proto-pairing: proto/ changed without a matching change in: ${missing[*]}" >&2
  exit 1
fi
echo 'repo:proto-pairing: ok'
