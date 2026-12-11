#!/usr/bin/env bash
set -euo pipefail
gate=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/secrets.sh
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
git -C "$repo" init -q
fail() { echo "$1" >&2; exit 1; }

printf '.env\n' >"$repo/.gitignore"
echo 'API_KEY=' >"$repo/.env.example"
# Split so this file itself holds no token. Ignored files are not scanned.
token='ghp_''aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0xR3uI6'
echo "GITHUB_TOKEN=$token" >"$repo/.env"
git -C "$repo" add .gitignore .env.example
bash "$gate" "$repo" >/dev/null 2>&1 || fail 'a clean tree should pass'

echo "token = \"$token\"" >"$repo/config.py"
if bash "$gate" "$repo" >/dev/null 2>&1; then fail 'should find a secret in the working tree'; fi
git -C "$repo" add config.py
if bash "$gate" --staged "$repo" >/dev/null 2>&1; then fail 'should find a staged secret'; fi
git -C "$repo" rm -qf config.py

git -C "$repo" add -f .env
echo 'A=1' >"$repo/.env"
if bash "$gate" "$repo" >/dev/null 2>&1; then fail 'should reject a tracked .env'; fi
echo 'secrets tests: ok'
