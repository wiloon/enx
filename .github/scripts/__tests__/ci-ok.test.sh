#!/usr/bin/env bash
# Tests for ci-ok.sh: `bash .github/scripts/__tests__/ci-ok.test.sh`.
#
# `decide` is tested directly on files; `wait` runs with a fake run fetch, a
# fake selector and second-scale bounds, so nothing touches the network.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
script=$(cd "$here/.." && pwd)/ci-ok.sh

failures=0
name=""

# shellcheck source=assert.sh
. "$here/assert.sh"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/ci-ok-test.XXXXXX")
trap 'rm -rf "$tmp"' EXIT

A=.github/workflows/a.yml
B=.github/workflows/b.yml
SELF=.github/workflows/ci-ok.yml

# run_line prints one RUNS line: path, id, status, conclusion.
run_line() { printf '%s\t%s\t%s\t%s\n' "$@"; }

# check_decide NAME EXPECTED RUNS WANT_VERDICT WANT_STATUS: EXPECTED and RUNS
# are the file contents.
check_decide() {
  name=$1
  printf '%s' "$2" >"$tmp/expected"
  printf '%s' "$3" >"$tmp/runs"
  local got status=0
  got=$(bash "$script" decide "$tmp/expected" "$tmp/runs") || status=$?
  if [ "$got" != "$4" ]; then
    fail "verdict '$got', want '$4'"
  elif [ "$status" -ne "$5" ]; then
    fail "exit $status, want $5"
  else
    pass
  fi
}

check_decide "an empty expected set with no runs passes" "" "" "pass" 0
check_decide "success and skipped runs pass" "$A
$B
" "$(run_line $A 1 completed success)
$(run_line $B 2 completed skipped)
" "pass" 0
check_decide "a failed run fails" "$A
" "$(run_line $A 1 completed failure)
" "fail $A=failure" 1
check_decide "a cancelled run fails" "$A
" "$(run_line $A 1 completed cancelled)
" "fail $A=cancelled" 1
check_decide "a run in progress is pending" "$A
" "$(run_line $A 1 in_progress '')
" "pending $A" 2
check_decide "an expected workflow with no run is pending" "$A
" "" "pending $A" 2
check_decide "ci-ok's own run is ignored" "" "$(run_line $SELF 9 in_progress '')
" "pass" 0
check_decide "the latest run of a workflow replaces an older failure" "$A
" "$(run_line $A 1 completed failure)
$(run_line $A 5 completed success)
" "pass" 0
check_decide "an unexpected extra run that failed fails" "$A
" "$(run_line $A 1 completed success)
$(run_line $B 2 completed failure)
" "fail $B=failure" 1
check_decide "fail wins over pending" "$A
$B
" "$(run_line $A 1 in_progress '')
$(run_line $B 2 completed timed_out)
" "fail $B=timed_out" 1

# A fake run fetch: the first call reports $A in progress, later calls success.
cat >"$tmp/fetch.sh" <<EOF
n=\$(cat "$tmp/calls" 2>/dev/null || echo 0)
echo \$((n + 1)) >"$tmp/calls"
if [ "\$n" -lt 1 ]; then
  printf '%s\t1\tin_progress\t\n' "$A"
else
  printf '%s\t1\tcompleted\tsuccess\n' "$A"
fi
EOF

# run_wait FETCH_CMD SELECTOR_CMD: polls every second, grace 2 s, deadline 4 s;
# sets $out and $status.
run_wait() {
  status=0
  out=$(CI_OK_INTERVAL=1 CI_OK_GRACE=2 CI_OK_DEADLINE=4 \
    CI_OK_FETCH="$1" CI_OK_SELECTOR="$2" bash "$script" wait base head 2>&1) || status=$?
}

name="wait passes once a run turns from in_progress to success"
rm -f "$tmp/calls"
run_wait "bash $tmp/fetch.sh" "echo $A"
if [ "$status" -ne 0 ]; then
  fail "exit $status: $out"
else
  pass
fi

name="wait fails with timeout when a run stays in progress"
run_wait "printf '%s\t1\tin_progress\t\n' $A" "echo $A"
if [ "$status" -ne 1 ] || [[ $out != *"$A=timeout"* ]]; then
  fail "exit $status: $out"
else
  pass
fi

name="wait fails with not-triggered when an expected workflow never appears"
run_wait "true" "echo $A"
if [ "$status" -ne 1 ] || [[ $out != *"$A=not-triggered"* ]]; then
  fail "exit $status: $out"
else
  pass
fi

name="wait passes at once when no workflow is expected"
run_wait "false" "true"
if [ "$status" -ne 0 ]; then
  fail "exit $status: $out"
else
  pass
fi

if [ "$failures" -ne 0 ]; then
  printf '%d test(s) failed\n' "$failures" >&2
  exit 1
fi
