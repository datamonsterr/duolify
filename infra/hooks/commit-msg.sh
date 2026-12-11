#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=/dev/null  # infra:lint runs shellcheck without -x; ci:lint checks the sourced file
source "$(dirname "${BASH_SOURCE[0]}")/../../scripts/repo/conventional-commit.sh"
IFS= read -r subject < "$1" || [[ -n ${subject:-} ]]
if ! is_conventional_subject "$subject"; then
  printf 'Commit subject must use Conventional Commits, e.g. chore(infra): add local stack\n' >&2
  exit 1
fi
