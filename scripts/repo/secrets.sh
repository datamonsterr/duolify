#!/usr/bin/env bash
# No secrets in the repo: gitleaks over the working tree (not history), and no tracked .env files.
# Usage: secrets.sh [--staged] [root]
#   --staged  scan only the staged diff (pre-commit)
set -euo pipefail
staged=false
if [[ ${1:-} == --staged ]]; then
  staged=true
  shift
fi
root=$(cd "${1:-$(dirname "${BASH_SOURCE[0]}")/../..}" && pwd)
config=$root/.gitleaks.toml
[[ -f $config ]] || config=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.gitleaks.toml
status=0

env_files=$(git -C "$root" ls-files | grep -E '(^|/)\.env(\.[^/]*)?$' | grep -vE '\.example$' || true)
if [[ -n $env_files ]]; then
  while IFS= read -r file; do
    echo "repo:secrets: tracked env file (only *.example may be committed): $file" >&2
  done <<<"$env_files"
  status=1
fi

if $staged; then
  gitleaks git --staged --config "$config" --redact --no-banner "$root" || status=1
else
  # `gitleaks dir` would also read ignored files (.env, node_modules, target), so scan a copy of
  # exactly the tracked and new files.
  scan=$(mktemp -d)
  trap 'rm -rf "$scan"' EXIT
  (
    cd "$root"
    git ls-files -z --cached --others --exclude-standard |
      while IFS= read -r -d '' file; do
        if [[ -f $file && ! -L $file ]]; then printf '%s\0' "$file"; fi
      done |
      tar --null --files-from=- -cf -
  ) | tar -xf - -C "$scan"
  # Run from inside the copy so path allowlists match repo-relative paths.
  (cd "$scan" && gitleaks dir --config "$config" --redact --no-banner --verbose .) || status=1
fi

((status == 0)) && echo 'repo:secrets: ok'
exit "$status"
