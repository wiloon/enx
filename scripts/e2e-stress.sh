#!/usr/bin/env bash
# Usage: scripts/e2e-stress.sh [ui|chrome|all] [playwright args...]
# Runs the e2e suites on a host made slow on purpose (#1578), so a timing bug
# reproduces on demand instead of by chance. `task e2e:stress` wraps it.
#
# - CPU limit: on Linux, the whole run (browser, next dev, enx-api, the test
#   runner) is pinned with taskset to STRESS_CPUS cores (default 2).
# - Parallel load: STRESS_LOAD busy loops (default: one per pinned core) run
#   on those same cores for the length of the run, so every process competes
#   for CPU the way it does when ser8 runs several tasks at once.
# - Timeouts: E2E_TIMEOUT_SCALE (default 3) scales every Playwright timeout
#   (e2e/timeout-scale.ts). A test that still fails has a timing bug, not a
#   short timeout.
# - ROUNDS (default 1) repeats the run; the script stops at the first failure.
#
# Without taskset (macOS) the run is not pinned: the busy loops then load every
# core, which is milder. Use ser8 for the acceptance runs.
#
# Extra arguments go to `playwright test`, e.g. a spec path or --repeat-each=5.
# The suites' usual needs still apply (Clerk keys for signed-in specs; see
# docs/agents/testing.md). enx-chrome's dist-e2e is built first, unloaded.
set -euo pipefail

suite="${1:-all}"
case "$suite" in
  ui|chrome|all) [ "$#" -eq 0 ] || shift ;;
  *) suite=all ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
cores="${STRESS_CPUS:-2}"
load="${STRESS_LOAD:-$cores}"
rounds="${ROUNDS:-1}"
export E2E_TIMEOUT_SCALE="${E2E_TIMEOUT_SCALE:-3}"

pin=()
if command -v taskset >/dev/null 2>&1; then
  pin=(taskset -c "0-$((cores - 1))")
else
  echo "taskset not found: running unpinned (load only)" >&2
fi

loaders=()
stop_load() {
  [ "${#loaders[@]}" -eq 0 ] || kill "${loaders[@]}" 2>/dev/null || true
  loaders=()
}
trap stop_load EXIT

start_load() {
  for _ in $(seq "$load"); do
    ${pin[@]+"${pin[@]}"} sh -c 'while :; do :; done' &
    loaders+=("$!")
  done
}

run_suite() {
  local dir="$1"
  shift
  echo "== $dir: ${pin[*]:-unpinned}, $load busy loops, E2E_TIMEOUT_SCALE=$E2E_TIMEOUT_SCALE" >&2
  (cd "$root/$dir" && ${pin[@]+"${pin[@]}"} pnpm exec playwright test "$@")
}

if [ "$suite" != ui ]; then
  (cd "$root/enx-chrome" && pnpm build:e2e)
fi

for round in $(seq "$rounds"); do
  echo "== round $round of $rounds" >&2
  start_load
  if [ "$suite" != chrome ]; then run_suite enx-ui "$@"; fi
  if [ "$suite" != ui ]; then run_suite enx-chrome "$@"; fi
  stop_load
done
echo "== stress run passed: $rounds round(s)" >&2
