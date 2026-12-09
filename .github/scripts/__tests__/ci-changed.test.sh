#!/usr/bin/env bash
# Tests for ci-changed.sh, driven through its dry-run command in throwaway
# repositories: `bash .github/scripts/__tests__/ci-changed.test.sh`.
#
# The selector reads each workflow's own path filter, so every case writes the
# workflow it needs. The fixtures live in the system temp dir; a killed run
# leaves nothing inside this worktree (#481).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)

failures=0
name=""

# shellcheck source=assert.sh
. "$here/assert.sh"

# new_repo starts a repository holding the selector and one workflow per task,
# each selecting docs/**, and commits it. Sets $repo.
new_repo() {
  repo=$(mktemp -d "${TMPDIR:-/tmp}/ci-changed-test.XXXXXX")
  trap 'rm -rf "$repo"' EXIT
  mkdir -p "$repo/.github/scripts" "$repo/.github/workflows"
  cp "$root/.github/scripts/ci-changed.sh" "$repo/.github/scripts/"
  for workflow in ci-scripts enx-api-ci enx-ui-ci enx-chrome-ci copied-files duplicates; do
    write_filter "$workflow" 'docs/**'
  done
  git -C "$repo" init -q
  git -C "$repo" add .
  git -C "$repo" -c user.name=Test -c user.email=test@example.com \
    commit -qm fixture
}

# write_filter replaces one workflow with a pull_request-only filter.
write_filter() {
  printf "on:\n  pull_request:\n    paths:\n      - '%s'\n" "$2" \
    >"$repo/.github/workflows/$1.yml"
}

# run_selector runs the selector against HEAD, leaving its status in $status
# and its streams in $out and $err.
run_selector() {
  local errfile="$repo/stderr.txt"
  set +e
  out=$(cd "$repo" && bash .github/scripts/ci-changed.sh HEAD 2>"$errfile")
  status=$?
  set -e
  err=$(<"$errfile")
}

new_repo

name="rejects unsupported operators and escapes"
before=$failures
for pattern in 'docs/v+.md' 'docs/v\+.md' 'docs/v?.md' 'docs/[ab].md'; do
  write_filter enx-api-ci "$pattern"
  run_selector
  if [ "$status" -eq 0 ]; then
    fail "'$pattern' was accepted"
  elif [[ $err != *"unsupported path pattern"* ]]; then
    fail "stderr for '$pattern' does not say why: $err"
  fi
done
if [ "$failures" -eq "$before" ]; then pass; fi

# #481: a top-level key after on:'s pull_request block must end the paths
# list, not be read as another entry, in a workflow with no push block.
name="a top-level permissions key ends the paths list"
printf "on:\n  pull_request:\n    paths:\n      - 'docs/**'\npermissions:\n  contents: read\n" \
  >"$repo/.github/workflows/enx-api-ci.yml"
run_selector
if [ "$status" -ne 0 ]; then
  fail "exited $status: $err"
elif [[ $out != *"No ci tasks selected"* ]]; then
  fail "did not select from an empty diff: $out"
else
  pass
fi

# The real duplicates.yml filter must select ci:duplicates for a change under
# each of the three sub-projects. The base commit holds the real workflow, so
# only the new file is in each diff.
name="the real duplicates.yml filter selects each sub-project tree"
cp "$root/.github/workflows/duplicates.yml" "$repo/.github/workflows/duplicates.yml"
git -C "$repo" add .
git -C "$repo" -c user.name=Test -c user.email=test@example.com commit -qm "real duplicates workflow"
before=$failures
for tree in enx-api enx-ui enx-chrome; do
  parent=$(git -C "$repo" rev-parse HEAD)
  mkdir -p "$repo/$tree"
  echo 'x' >"$repo/$tree/a.ts"
  git -C "$repo" add .
  git -C "$repo" -c user.name=Test -c user.email=test@example.com commit -qm "add $tree/a.ts"
  set +e
  out=$(cd "$repo" && CI_DRY_RUN=1 bash .github/scripts/ci-changed.sh "$parent" 2>&1)
  status=$?
  set -e
  if [ "$status" -ne 0 ]; then
    fail "$tree: exited $status: $out"
  elif [[ $out != *"select ci:duplicates: $tree/a.ts (filter '$tree/**')"* ]]; then
    fail "$tree: ci:duplicates not selected by its filter: $out"
  fi
done
if [ "$failures" -eq "$before" ]; then pass; fi

# List mode prints the selected workflow paths on stdout and nothing else
# there, and an empty selection prints nothing.
name="list mode prints the selected workflow paths on stdout"
parent=$(git -C "$repo" rev-parse HEAD)
mkdir -p "$repo/docs"
echo 'x' >"$repo/docs/a.md"
git -C "$repo" add .
git -C "$repo" -c user.name=Test -c user.email=test@example.com commit -qm "add docs/a.md"
want=$(printf '.github/workflows/%s.yml\n' ci-scripts enx-api-ci enx-ui-ci enx-chrome-ci copied-files)
set +e
out=$(cd "$repo" && CI_LIST_WORKFLOWS=1 bash .github/scripts/ci-changed.sh "$parent" 2>/dev/null)
status=$?
set -e
if [ "$status" -ne 0 ]; then
  fail "exited $status: $out"
elif [ "$out" != "$want" ]; then
  fail "stdout was: $out"
else
  pass
fi

name="list mode prints nothing for a docs-only change"
parent=$(git -C "$repo" rev-parse HEAD)
echo 'x' >"$repo/README.md"
git -C "$repo" add .
git -C "$repo" -c user.name=Test -c user.email=test@example.com commit -qm "add README"
set +e
out=$(cd "$repo" && CI_LIST_WORKFLOWS=1 bash .github/scripts/ci-changed.sh "$parent" 2>/dev/null)
status=$?
set -e
if [ "$status" -ne 0 ]; then
  fail "exited $status: $out"
elif [ -n "$out" ]; then
  fail "stdout was: $out"
else
  pass
fi

if [ "$failures" -ne 0 ]; then
  printf '%d test(s) failed\n' "$failures" >&2
  exit 1
fi
