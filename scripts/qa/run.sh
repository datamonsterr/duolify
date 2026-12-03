#!/usr/bin/env bash
# Run a local QA command with inherited disk TMPDIR, reusable Playwright/pnpm/Go
# caches, and automatic cleanup of only the disposable scratch dir created here.
#
# Usage:
#   scripts/qa/run.sh [--keep | --keep-scratch] [--keep-on-failure] [--] <command> [args...]
#
# Env:
#   QA_KEEP_SCRATCH=1      Keep QA_SCRATCH_DIR after exit (prints path)
#   QA_KEEP_ON_FAILURE=1   Keep QA_SCRATCH_DIR only when the command exits non-zero
#   QA_ALLOW_TMPFS=1       Allow TMPDIR on tmpfs instead of falling back to disk cache
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
Usage: qa:run [--keep | --keep-scratch] [--keep-on-failure] [--] <command> [args...]

Runs <command> with:
  - inherited disk TMPDIR (falling back to ${XDG_CACHE_HOME:-$HOME/.cache}/duolify-qa/tmp)
  - shared managed PLAYWRIGHT_BROWSERS_PATH, pnpm_config_store_dir, GOCACHE, GOMODCACHE
  - disposable QA_SCRATCH_DIR (and GOTMPDIR/TMPDIR inside it) removed when the command ends
EOF
}

keep_scratch=0
keep_on_failure=0

while [[ $# -gt 0 ]]; do
  case $1 in
    --keep | --keep-scratch)
      keep_scratch=1
      shift
      ;;
    --keep-on-failure)
      keep_on_failure=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      printf 'qa:run: unknown option: %s\n' "$1" >&2
      usage
      exit 2
      ;;
    *)
      break
      ;;
  esac
done

if [[ $# -eq 0 ]]; then
  usage
  exit 2
fi

is_true() {
  [[ ${1:-} == 1 || ${1:-} == true ]]
}

is_tmpfs() {
  local check=$1 fstype
  while [[ ! -e $check && $check != / && $check != . ]]; do
    check=$(dirname "$check")
  done
  [[ -e $check ]] || return 1
  fstype=$(df -PT "$check" 2>/dev/null | awk 'NR==2 {print $2}' || true)
  [[ $fstype == tmpfs ]]
}

uname_s=$(uname -s 2>/dev/null || printf 'Linux')
xdg_cache=${XDG_CACHE_HOME:-$HOME/.cache}
xdg_data=${XDG_DATA_HOME:-$HOME/.local/share}
fallback_tmp=$xdg_cache/duolify-qa/tmp

if [[ -n ${TMPDIR:-} ]]; then
  if ! is_true "${QA_ALLOW_TMPFS:-0}" && is_tmpfs "$TMPDIR"; then
    printf 'qa:run: ignoring tmpfs TMPDIR (%s); using %s (set QA_ALLOW_TMPFS=1 to override)\n' \
      "$TMPDIR" "$fallback_tmp" >&2
    base_tmp=$fallback_tmp
  else
    base_tmp=$TMPDIR
  fi
else
  base_tmp=$fallback_tmp
fi

mkdir -p "$base_tmp"
qa_scratch=$(mktemp -d "${base_tmp%/}/duolify-qa.XXXXXX")
qa_tmp=$qa_scratch/tmp
mkdir -p "$qa_tmp"

cmd_status=1
# shellcheck disable=SC2329 # Invoked by the EXIT trap.
cleanup() {
  local status=$cmd_status
  if [[ -z ${qa_scratch:-} || ! -d $qa_scratch ]]; then
    return
  fi
  if [[ $keep_scratch == 1 ]] || is_true "${QA_KEEP_SCRATCH:-0}"; then
    printf 'qa:run: kept scratch at %s\n' "$qa_scratch" >&2
    return
  fi
  if [[ $status != 0 ]] && { [[ $keep_on_failure == 1 ]] || is_true "${QA_KEEP_ON_FAILURE:-0}"; }; then
    printf 'qa:run: kept scratch after failure (exit %s) at %s\n' "$status" "$qa_scratch" >&2
    return
  fi
  rm -rf -- "$qa_scratch"
}
trap cleanup EXIT
trap 'cmd_status=130; exit 130' INT
trap 'cmd_status=143; exit 143' TERM

if [[ $uname_s == Darwin ]]; then
  default_pw=$HOME/Library/Caches/ms-playwright
  default_pnpm=$HOME/Library/pnpm/store
else
  default_pw=$xdg_cache/ms-playwright
  default_pnpm=$xdg_data/pnpm/store
fi

export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$default_pw}"
export pnpm_config_store_dir="${pnpm_config_store_dir:-${PNPM_CONFIG_STORE_DIR:-$default_pnpm}}"

if [[ -z ${GOCACHE:-} ]]; then
  go_cache=""
  if command -v go >/dev/null 2>&1; then
    go_cache=$(go env GOCACHE 2>/dev/null || true)
  fi
  export GOCACHE="${go_cache:-$xdg_cache/go-build}"
fi

if [[ -z ${GOMODCACHE:-} ]]; then
  go_mod_cache=""
  if command -v go >/dev/null 2>&1; then
    go_mod_cache=$(go env GOMODCACHE 2>/dev/null || true)
  fi
  export GOMODCACHE="${go_mod_cache:-${GOPATH:-$HOME/go}/pkg/mod}"
fi

export GOTMPDIR="${GOTMPDIR:-$qa_tmp}"
export QA_SCRATCH_DIR="$qa_scratch"
export TMPDIR="$qa_tmp"
export TEMP="$qa_tmp"
export TMP="$qa_tmp"

set +e
"$@"
cmd_status=$?
set -e
exit "$cmd_status"
