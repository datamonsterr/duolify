#!/usr/bin/env bash
# The pull request title ($PR_TITLE) follows Conventional Commits.
set -euo pipefail
# shellcheck source=scripts/repo/conventional-commit.sh
source "$(dirname "${BASH_SOURCE[0]}")/conventional-commit.sh"

if [[ -z ${PR_TITLE:-} ]]; then
  echo 'repo:pr-title: skipped, PR_TITLE is not set'
  exit 0
fi
if ! is_conventional_subject "$PR_TITLE"; then
  printf 'repo:pr-title: PR title must use Conventional Commits, e.g. "feat(api): add streak freeze". Got: %s\n' "$PR_TITLE" >&2
  exit 1
fi
echo 'repo:pr-title: ok'
