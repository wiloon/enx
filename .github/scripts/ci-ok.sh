#!/usr/bin/env bash
# Backs the `ci-ok` check (.github/workflows/ci-ok.yml): one check that reports
# on every pull request, so the main ruleset can require it.
#
#   ci-ok.sh decide EXPECTED RUNS
#       EXPECTED: file of workflow paths the PR should trigger, one per line.
#       RUNS: tab-separated lines `path  run_id  status  conclusion`.
#       Prints `pass`, `pending <paths>` or `fail <path=conclusion ...>` and
#       exits 0, 2 or 1. Rules: ci-ok's own runs are ignored; per workflow only
#       the run with the highest run_id counts (a re-run keeps its id and the
#       API reports its latest attempt); the set checked is EXPECTED plus any
#       other run present; a missing or unfinished run is pending; only
#       `success` and `skipped` pass; fail wins over pending.
#   ci-ok.sh wait BASE HEAD
#       Computes EXPECTED with `ci-changed.sh` list mode, then polls the runs of
#       HEAD until pass or fail. Environment (seconds, for tests to shrink):
#         CI_OK_INTERVAL  poll interval, default 30
#         CI_OK_GRACE     an expected workflow with no run after this fails as
#                         `<path>=not-triggered`, default 600
#         CI_OK_DEADLINE  anything still pending after this fails as
#                         `<path>=timeout`, default 3300
#         CI_OK_FETCH     command printing the RUNS TSV (default: gh api)
#         CI_OK_SELECTOR  command printing EXPECTED (default: ci-changed.sh)
#
# A timeout or a missing run fails; it never passes. Needs bash, awk and, for
# the defaults, gh and git.
set -euo pipefail

SELF=.github/workflows/ci-ok.yml
here=$(cd "$(dirname "$0")" && pwd)

decide() {
  local verdict
  verdict=$(awk -v self="$SELF" '
    BEGIN { FS = "\t" }
    FILENAME == ARGV[1] {
      if ($0 != "" && !($0 in listed)) { listed[$0] = 1; order[++n] = $0 }
      next
    }
    $0 == "" || $1 == self { next }
    {
      if (!($1 in listed) && !($1 in extra)) { extra[$1] = 1; order[++n] = $1 }
      if (!($1 in id) || $2 + 0 > id[$1] + 0) { id[$1] = $2; st[$1] = $3; co[$1] = $4 }
    }
    END {
      for (i = 1; i <= n; i++) {
        p = order[i]
        if (!(p in id) || st[p] != "completed") pend = pend (pend == "" ? "" : " ") p
        else if (co[p] != "success" && co[p] != "skipped") bad = bad (bad == "" ? "" : " ") p "=" co[p]
      }
      if (bad != "") print "fail " bad
      else if (pend != "") print "pending " pend
      else print "pass"
    }
  ' "$1" "$2")
  echo "$verdict"
  case $verdict in
    pass) return 0 ;;
    pending*) return 2 ;;
    *) return 1 ;;
  esac
}

fetch_runs() {
  if [ -n "${CI_OK_FETCH:-}" ]; then
    bash -c "$CI_OK_FETCH"
  else
    gh api "repos/{owner}/{repo}/actions/runs?head_sha=$1&event=pull_request" --paginate \
      --jq '.workflow_runs[] | [.path, .id, .status, (.conclusion // "")] | @tsv'
  fi
}

wait_for() {
  local base=$1 head=$2
  local interval=${CI_OK_INTERVAL:-30} grace=${CI_OK_GRACE:-600} deadline=${CI_OK_DEADLINE:-3300}
  local expected runs verdict status paths path out
  dir=$(mktemp -d "${TMPDIR:-/tmp}/ci-ok.XXXXXX")
  trap 'rm -rf "$dir"' EXIT
  expected=$dir/expected
  runs=$dir/runs

  if [ -n "${CI_OK_SELECTOR:-}" ]; then
    bash -c "$CI_OK_SELECTOR" >"$expected"
  else
    CI_LIST_WORKFLOWS=1 bash "$here/ci-changed.sh" "$base" >"$expected"
  fi
  if [ ! -s "$expected" ]; then
    echo "pass (no workflow triggered by this change)"
    return 0
  fi

  SECONDS=0
  while true; do
    # A failed fetch is retried at the next poll; the deadline bounds it.
    if fetch_runs "$head" >"$runs.new" 2>"$dir/fetch.err"; then
      mv "$runs.new" "$runs"
    else
      echo "ci-ok: fetching runs failed: $(cat "$dir/fetch.err")" >&2
      : >>"$runs"
    fi
    status=0
    verdict=$(decide "$expected" "$runs") || status=$?
    echo "[$SECONDS s] $verdict"
    [ "$status" -eq 2 ] || return "$status"

    paths=${verdict#pending }
    if [ "$SECONDS" -ge "$deadline" ]; then
      out=""
      for path in $paths; do out="$out $path=timeout"; done
      echo "fail${out}"
      return 1
    fi
    if [ "$SECONDS" -ge "$grace" ]; then
      out=""
      for path in $paths; do
        cut -f1 "$runs" | grep -Fxq -- "$path" || out="$out $path=not-triggered"
      done
      if [ -n "$out" ]; then
        echo "fail${out}"
        return 1
      fi
    fi
    sleep "$interval"
  done
}

case ${1:-} in
  decide)
    [ $# -eq 3 ] || { echo "usage: ci-ok.sh decide EXPECTED RUNS" >&2; exit 64; }
    decide "$2" "$3"
    ;;
  wait)
    [ $# -eq 3 ] || { echo "usage: ci-ok.sh wait BASE HEAD" >&2; exit 64; }
    wait_for "$2" "$3"
    ;;
  *)
    echo "usage: ci-ok.sh decide EXPECTED RUNS | wait BASE HEAD" >&2
    exit 64
    ;;
esac
