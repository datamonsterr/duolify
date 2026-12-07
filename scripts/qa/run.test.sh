#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
runner="$repo_root/scripts/qa/run.sh"

is_tmpfs() {
  local check=$1 fstype
  while [[ ! -e $check && $check != / && $check != . ]]; do
    check=$(dirname "$check")
  done
  [[ -e $check ]] || return 1
  fstype=$(df -PT "$check" 2>/dev/null | awk 'NR==2 {print $2}' || true)
  [[ $fstype == tmpfs ]]
}

if [[ -n ${TMPDIR:-} ]] && ! is_tmpfs "$TMPDIR"; then
  base_test_tmp=$TMPDIR
else
  base_test_tmp=${XDG_CACHE_HOME:-$HOME/.cache}
fi
mkdir -p "$base_test_tmp"
test_root=$(mktemp -d "${base_test_tmp%/}/duolify-qa-test.XXXXXX")
trap 'rm -rf -- "$test_root"' EXIT

probe="$test_root/probe.sh"
cat >"$probe" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
mode=${1:-env}
case $mode in
  env)
    printf '%s|%s|%s|%s|%s|%s|%s\n' \
      "$QA_SCRATCH_DIR" "$TMPDIR" "$GOTMPDIR" "$PLAYWRIGHT_BROWSERS_PATH" \
      "$pnpm_config_store_dir" "$GOCACHE" "$GOMODCACHE"
    if [[ -n ${2:-} ]]; then
      printf 'temp-artifact\n' >"$QA_SCRATCH_DIR/log.txt"
      printf 'temp-file\n' >"$TMPDIR/tmp.txt"
      printf 'result\n' >"$2/report.txt"
    fi
    ;;
  scratch)
    printf '%s\n' "$QA_SCRATCH_DIR"
    if [[ -n ${2:-} ]]; then
      touch "$QA_SCRATCH_DIR/$2"
    fi
    if [[ -n ${3:-} ]]; then
      exit "$3"
    fi
    ;;
  arg)
    printf '%s|%s\n' "${2:-}" "$QA_SCRATCH_DIR"
    ;;
  explicit)
    printf '%s|%s|%s\n' "$PLAYWRIGHT_BROWSERS_PATH" "$pnpm_config_store_dir" "$GOTMPDIR"
    ;;
esac
EOF
chmod +x "$probe"

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

assert_eq() {
  local expected=$1 actual=$2 msg=$3
  if [[ $actual != "$expected" ]]; then
    fail "$msg: expected '$expected', got '$actual'"
  fi
}

assert_prefix() {
  local prefix=$1 actual=$2 msg=$3
  case "$actual" in
    "$prefix"/*) ;;
    *) fail "$msg: expected prefix '$prefix/', got '$actual'" ;;
  esac
}

assert_not_exists() {
  local path=$1 msg=$2
  if [[ -e $path ]]; then
    fail "$msg: expected '$path' to be removed"
  fi
}

assert_exists() {
  local path=$1 msg=$2
  if [[ ! -e $path ]]; then
    fail "$msg: expected '$path' to exist"
  fi
}

# 1. Missing command returns exit 2.
set +e
"$runner" >/dev/null 2>"$test_root/missing-cmd.err"
rc=$?
set -e
assert_eq 2 "$rc" "missing command exit code"

# 2. Inherits disk TMPDIR, sets reusable caches, cleans scratch on exit 0, preserves results/caches.
disk_tmp="$test_root/disk-tmp"
xdg_cache="$test_root/xdg-cache"
xdg_data="$test_root/xdg-data"
results_dir="$test_root/results"
work_dir="$test_root/work"
mkdir -p "$disk_tmp" "$xdg_cache/ms-playwright" "$xdg_data/pnpm/store" "$results_dir" "$work_dir"
printf 'keep-me\n' >"$work_dir/tracked.txt"
printf 'cached-browser\n' >"$xdg_cache/ms-playwright/marker"

out_env=$(
  cd "$work_dir"
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    GOCACHE="$xdg_cache/go-build" GOMODCACHE="$test_root/gomod" \
    bash "$runner" "$probe" env "$results_dir"
)

IFS='|' read -r scratch tmpdir gotmpdir pw pnpm gocache gomodcache <<<"$out_env"
assert_prefix "$disk_tmp" "$scratch" "QA_SCRATCH_DIR should inherit disk TMPDIR"
assert_eq "$scratch/tmp" "$tmpdir" "child TMPDIR should live inside QA_SCRATCH_DIR"
assert_eq "$scratch/tmp" "$gotmpdir" "child GOTMPDIR should live inside QA_SCRATCH_DIR"
assert_eq "$xdg_cache/ms-playwright" "$pw" "PLAYWRIGHT_BROWSERS_PATH should reuse managed cache"
assert_eq "$xdg_data/pnpm/store" "$pnpm" "pnpm_config_store_dir should reuse managed store"
assert_eq "$xdg_cache/go-build" "$gocache" "GOCACHE should reuse managed cache"
assert_eq "$test_root/gomod" "$gomodcache" "GOMODCACHE should reuse managed cache"
assert_not_exists "$scratch" "scratch dir should be cleaned up on success"
assert_exists "$results_dir/report.txt" "results outside scratch must be preserved"
assert_exists "$work_dir/tracked.txt" "working tree must be preserved"
assert_exists "$xdg_cache/ms-playwright/marker" "Playwright cache must be preserved"

# 3. Fallback when TMPDIR is unset.
unset_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" "$probe" scratch
)
assert_prefix "$xdg_cache/duolify-qa/tmp" "$unset_scratch" "unset TMPDIR should fall back to XDG_CACHE_HOME"
assert_not_exists "$unset_scratch" "fallback scratch should be cleaned up"

# 4. Guards against tmpfs TMPDIR unless QA_ALLOW_TMPFS=1.
fake_bin="$test_root/fake-bin"
mkdir -p "$fake_bin"
cat >"$fake_bin/df" <<'EOF'
#!/usr/bin/env bash
printf 'Filesystem Type\ntmpfs tmpfs\n'
EOF
chmod +x "$fake_bin/df"

fake_tmpfs="$test_root/fake-tmpfs"
mkdir -p "$fake_tmpfs"
tmpfs_scratch=$(
  env -i PATH="$fake_bin:$PATH" HOME="$test_root/home" TMPDIR="$fake_tmpfs" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" "$probe" scratch 2>"$test_root/case4.err"
)
assert_prefix "$xdg_cache/duolify-qa/tmp" "$tmpfs_scratch" "tmpfs TMPDIR should fall back to disk cache"
assert_not_exists "$tmpfs_scratch" "scratch from tmpfs fallback should be cleaned up"

allow_tmpfs_scratch=$(
  env -i PATH="$fake_bin:$PATH" HOME="$test_root/home" TMPDIR="$fake_tmpfs" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" QA_ALLOW_TMPFS=1 \
    bash "$runner" "$probe" scratch
)
assert_prefix "$fake_tmpfs" "$allow_tmpfs_scratch" "QA_ALLOW_TMPFS=1 should allow tmpfs TMPDIR"
assert_not_exists "$allow_tmpfs_scratch" "scratch under QA_ALLOW_TMPFS=1 should be cleaned up"

# 5. Failure exit code is preserved and scratch is still cleaned up by default.
set +e
fail_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" "$probe" scratch "" 42
)
rc=$?
set -e
assert_eq 42 "$rc" "wrapped command failure code must be preserved"
assert_not_exists "$fail_scratch" "scratch dir should be cleaned up on failure by default"

# 6. Explicit retention: --keep-scratch / QA_KEEP_SCRATCH=1 keeps on success; --keep-on-failure keeps only on failure.
keep_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" --keep-scratch "$probe" scratch kept 2>"$test_root/case6.err"
)
assert_exists "$keep_scratch/kept" "--keep-scratch must retain scratch"

keep_env_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" QA_KEEP_SCRATCH=1 \
    bash "$runner" "$probe" scratch kept-env 2>"$test_root/case6-env.err"
)
assert_exists "$keep_env_scratch/kept-env" "QA_KEEP_SCRATCH=1 must retain scratch"

kof_ok_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" --keep-on-failure "$probe" scratch
)
assert_not_exists "$kof_ok_scratch" "--keep-on-failure must clean up when command succeeds"

set +e
kof_fail_scratch=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" --keep-on-failure "$probe" scratch debug 7 2>"$test_root/case6c.err"
)
rc=$?
set -e
assert_eq 7 "$rc" "--keep-on-failure must preserve failure exit code"
assert_exists "$kof_fail_scratch/debug" "--keep-on-failure must retain scratch on failure"

# 7. Flags after the command name are passed through to the command, not parsed by run.sh.
out_passthrough=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    bash "$runner" "$probe" arg --keep-scratch
)
IFS='|' read -r passthrough_arg passthrough_scratch <<<"$out_passthrough"
assert_eq "--keep-scratch" "$passthrough_arg" "command flags must pass through"
assert_not_exists "$passthrough_scratch" "command flag --keep-scratch must not toggle runner retention"

# 8. Preserves explicit PLAYWRIGHT_BROWSERS_PATH, PNPM_CONFIG_STORE_DIR, and GOTMPDIR.
out_explicit=$(
  env -i PATH="$PATH" HOME="$test_root/home" TMPDIR="$disk_tmp" \
    XDG_CACHE_HOME="$xdg_cache" XDG_DATA_HOME="$xdg_data" \
    PLAYWRIGHT_BROWSERS_PATH="$test_root/custom-pw" \
    PNPM_CONFIG_STORE_DIR="$test_root/custom-pnpm" \
    GOTMPDIR="$test_root/custom-gotmp" \
    bash "$runner" "$probe" explicit
)
IFS='|' read -r custom_pw custom_pnpm custom_gotmp <<<"$out_explicit"
assert_eq "$test_root/custom-pw" "$custom_pw" "explicit PLAYWRIGHT_BROWSERS_PATH must be preserved"
assert_eq "$test_root/custom-pnpm" "$custom_pnpm" "explicit PNPM_CONFIG_STORE_DIR must be preserved"
assert_eq "$test_root/custom-gotmp" "$custom_gotmp" "explicit GOTMPDIR must be preserved"

printf 'PASS: scripts/qa/run.test.sh (all checks)\n'
