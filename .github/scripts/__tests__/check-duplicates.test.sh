#!/usr/bin/env bash
# Tests for check-duplicates.sh, run against throwaway git repositories in the
# system temp dir: `bash .github/scripts/__tests__/check-duplicates.test.sh`.
# Each case commits a base and a change, then runs `check-duplicates.sh <base>`
# from the repository root. The cases fetch jscpd through npx, so they need
# network access.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)

failures=0
name=""
repo=""
trap '[ -z "$repo" ] || rm -rf "$repo"' EXIT

fail() {
  printf 'not ok - %s: %s\n' "$name" "$1" >&2
  failures=$((failures + 1))
}

pass() {
  printf 'ok - %s\n' "$name"
}

git_in() {
  git -C "$repo" -c user.name=Test -c user.email=test@example.com "$@"
}

# new_repo starts a repository holding the check, a check-copied-files.sh with
# one PAIRS entry, and a seed commit. Sets $repo.
new_repo() {
  [ -z "$repo" ] || rm -rf "$repo"
  repo=$(mktemp -d "${TMPDIR:-/tmp}/check-duplicates-test.XXXXXX")
  mkdir -p "$repo/.github/scripts" "$repo/enx-api/build" "$repo/enx-ui/src/lib" "$repo/enx-chrome/src/lib"
  cp "$root/.github/scripts/check-duplicates.sh" "$repo/.github/scripts/"
  cat >"$repo/.github/scripts/check-copied-files.sh" <<'PAIRS_EOF'
PAIRS=(
  "enx-chrome/src/lib/x.ts enx-ui/src/lib/x.ts"
)
PAIRS_EOF
  git_in init -q
  echo 'export const seed = 1' >"$repo/enx-ui/src/seed.ts"
  git_in add .
  git_in commit -qm seed
}

# body <tag> prints a 30-line TypeScript function of real statements. A
# different tag gives different tokens.
body() {
  local tag=$1 i
  echo "export function work${tag}(input: Record<string, number>): number {"
  echo "  let total${tag} = 0"
  for i in $(seq 1 27); do
    echo "  total${tag} += input.k${tag}${i} * ${i} + Math.max(input.m${tag}${i}, ${i})"
  done
  echo "  return total${tag}"
  echo "}"
}

commit_all() {
  git_in add -A
  git_in commit -qm "$1"
}

# run_check runs the check against $1 (default: the parent of HEAD), leaving
# its status in $status and its streams in $out and $err.
run_check() {
  local ref=${1:-HEAD~1} errfile="$repo/stderr.txt"
  set +e
  out=$(cd "$repo" && bash .github/scripts/check-duplicates.sh "$ref" 2>"$errfile")
  status=$?
  set -e
  err=$(<"$errfile")
  rm -f "$errfile"
}

expect_pass() {
  if [ "$status" -ne 0 ]; then fail "exited $status: $out $err"; else pass; fi
}

expect_fail_naming() { # expect_fail_naming <path>...
  if [ "$status" -eq 0 ]; then
    fail "passed: $out"
    return
  fi
  local p
  for p in "$@"; do
    [[ $out == *"$p"* ]] || { fail "output does not name $p: $out"; return; }
  done
  [[ $out == *'AGENTS.md "Reuse before you write"'* ]] || { fail "output lacks the reuse rule: $out"; return; }
  pass
}

name="no change against BASE passes"
new_repo
run_check HEAD
expect_pass

name="a copied 30-line function in the same sub-project fails"
new_repo
body A >"$repo/enx-ui/src/a.ts"
commit_all original
body A >"$repo/enx-ui/src/b.ts"
commit_all copy
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts

name="shifting the lines of an existing clone passes"
new_repo
body A >"$repo/enx-ui/src/a.ts"
body A >"$repo/enx-ui/src/b.ts"
commit_all clone
{ echo 'export const shift = 1'; cat "$repo/enx-ui/src/a.ts"; } >"$repo/enx-ui/src/a2.ts"
mv "$repo/enx-ui/src/a2.ts" "$repo/enx-ui/src/a.ts"
commit_all shift
run_check
expect_pass

name="editing both sides of an existing clone to the same new tokens fails"
new_repo
body A >"$repo/enx-ui/src/a.ts"
body A >"$repo/enx-ui/src/b.ts"
commit_all clone
body B >"$repo/enx-ui/src/a.ts"
body B >"$repo/enx-ui/src/b.ts"
commit_all edit
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts

name="editing both files of a PAIRS entry identically passes"
new_repo
body A >"$repo/enx-chrome/src/lib/x.ts"
body A >"$repo/enx-ui/src/lib/x.ts"
commit_all pair
body B >"$repo/enx-chrome/src/lib/x.ts"
body B >"$repo/enx-ui/src/lib/x.ts"
commit_all edit
run_check
expect_pass

name="a new file copying a PAIRS file fails"
new_repo
body A >"$repo/enx-chrome/src/lib/x.ts"
body A >"$repo/enx-ui/src/lib/x.ts"
commit_all pair
body A >"$repo/enx-ui/src/lib/third.ts"
commit_all third
run_check
expect_fail_naming enx-ui/src/lib/third.ts

name="a .ts function copied into a .tsx file fails"
new_repo
body A >"$repo/enx-chrome/src/a.ts"
commit_all original
body A >"$repo/enx-ui/src/b.tsx"
commit_all copy
run_check
expect_fail_naming enx-chrome/src/a.ts enx-ui/src/b.tsx

name="a copy under enx-api/build fails"
new_repo
body A >"$repo/enx-api/build/a.ts"
commit_all original
body A >"$repo/enx-api/build/b.ts"
commit_all copy
run_check
expect_fail_naming enx-api/build/a.ts enx-api/build/b.ts

name="a clone that exists only in an uncommitted file is not reported"
new_repo
body A >"$repo/enx-ui/src/a.ts"
commit_all original
body A >"$repo/enx-ui/src/b.ts"
run_check
expect_pass

if [ "$failures" -ne 0 ]; then
  printf '%d test(s) failed\n' "$failures" >&2
  exit 1
fi
