#!/usr/bin/env bash
# The one Conventional Commits rule, sourced by infra/hooks/commit-msg.sh and scripts/repo/pr-title.sh.

conventional_pattern='^(feat|fix|chore|docs|test|refactor|ci|build|perf|style|revert|merge)(\([a-zA-Z0-9_./-]+\))?(!)?: .+'
# Git-generated subjects (merge, revert, autosquash) are allowed as-is.
generated_pattern='^(Merge |Revert "|(fixup|squash|amend)! )'

is_conventional_subject() {
  [[ $1 =~ $generated_pattern || $1 =~ $conventional_pattern ]]
}
