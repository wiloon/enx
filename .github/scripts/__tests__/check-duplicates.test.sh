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

# stmts <tag> <count> prints count statements of real code (about 15 jscpd
# tokens each); body and the short fixtures below share it.
stmts() {
  local i
  for i in $(seq 1 "$2"); do
    echo "  total${1} += input.k${1}${i} * ${i} + Math.max(input.m${1}${i}, ${i})"
  done
}

# body <tag> prints a 30-line TypeScript function of real statements. A
# different tag gives different tokens.
body() {
  local tag=$1
  echo "export function work${tag}(input: Record<string, number>): number {"
  echo "  let total${tag} = 0"
  stmts "$tag" 27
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

# clone_pair <tag> commits the same body in enx-ui/src/a.ts and b.ts.
clone_pair() {
  body "$1" >"$repo/enx-ui/src/a.ts"
  body "$1" >"$repo/enx-ui/src/b.ts"
  commit_all clone
}

# edit_first_line <file> <sed expression> edits line 1 of a file in enx-ui/src.
edit_first_line() {
  sed -i "1$2" "$repo/enx-ui/src/$1"
}

# lower_min <MIN_LINES|MIN_TOKENS> <value> lowers one threshold in the copy of
# the check inside $repo; new_repo restores the production 5 / 50.
lower_min() {
  sed -i "s/^$1=.*/$1=$2/" "$repo/.github/scripts/check-duplicates.sh"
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

# js-ts strips interface declarations, leaving repeated export tokens even
# when every interface and field name is distinct.
interfaces() {
  local i
  for i in $(seq 1 60); do
    printf 'export interface Model%s {\n' "$i"
    if [[ " $* " == *" $i "* ]]; then
      seq -f '  shared%g: string | number' 1 12
    else
      printf '  field%s: string\n' "$i"
    fi
    printf '}\n\n'
  done
}

name="distinct interfaces do not form an overlapping self-clone"
new_repo
interfaces >"$repo/enx-ui/src/models.ts"
commit_all interfaces
run_check
expect_pass

name="an independent same-file copy fails"
new_repo
{ body A; echo; body A; } >"$repo/enx-ui/src/a.ts"
commit_all copy
run_check
expect_fail_naming enx-ui/src/a.ts

name="overlapping interface report containing new independent copied fields fails"
new_repo
interfaces >"$repo/enx-ui/src/models.ts"
commit_all original
interfaces 10 40 >"$repo/enx-ui/src/models.ts"
commit_all interfaces
run_check
expect_fail_naming enx-ui/src/models.ts:37-52 enx-ui/src/models.ts:168-183

name="three consecutive copies form a genuine overlapping clone"
new_repo
{ body A; body A; body A; } >"$repo/enx-ui/src/a.ts"
commit_all repeat
run_check
expect_fail_naming enx-ui/src/a.ts:1-62 enx-ui/src/a.ts:32-93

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

# Six of them are over 5 lines and 50 tokens, under the old 20 lines / 120.
# A file wraps them in a head and a tail with its own tokens, so jscpd cannot
# extend a match past the block.
wrapped() { # wrapped <file tag> <body from stdin>
  echo "export const head${1} = '${1}head'"
  cat
  echo "export const tail${1} = '${1}tail'"
}

expect_markers_help() {
  local m
  for m in jscpd:ignore-start jscpd:ignore-end reason narrow; do
    [[ $out == *"$m"* || $err == *"$m"* ]] || fail "failure output lacks '$m': $out $err"
  done
}

name="a copied six-line block in one sub-project fails and explains the inline markers"
new_repo
stmts Z 6 | wrapped A >"$repo/enx-ui/src/a.ts"
commit_all original
stmts Z 6 | wrapped B >"$repo/enx-ui/src/b.ts"
commit_all copy
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts
expect_markers_help

four_lines() { # the 4-line, 50+ token repeat in two files
  stmts Y 4 | wrapped A >"$repo/enx-ui/src/a.ts"
  commit_all original
  stmts Y 4 | wrapped B >"$repo/enx-ui/src/b.ts"
  commit_all copy
}

few_tokens() { # the 6-line, under-50-token repeat in two files
  seq -f 'a%g()' 1 6 | wrapped A >"$repo/enx-ui/src/a.ts"
  commit_all original
  seq -f 'a%g()' 1 6 | wrapped B >"$repo/enx-ui/src/b.ts"
  commit_all copy
}

name="a four-line repeat with at least 50 tokens passes"
new_repo
four_lines
run_check
expect_pass

name="the four-line repeat is detected once only MIN_LINES is lowered to 4"
new_repo
lower_min MIN_LINES 4
four_lines
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts

name="a repeat of enough lines but under 50 tokens passes"
new_repo
few_tokens
run_check
expect_pass

name="the few-token repeat is detected once only MIN_TOKENS is lowered to 20"
new_repo
lower_min MIN_TOKENS 20
few_tokens
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts

name="editing one token in the middle of one side of a clone passes"
new_repo
clone_pair A
sed -i '15s/\* 13/* 99999/' "$repo/enx-ui/src/a.ts"
commit_all edit
run_check
expect_pass

name="appending a fresh occurrence of a surviving fragment fails"
new_repo
clone_pair A
clone_commit=$(git_in rev-parse HEAD)
sed -i '15s/\* 13/* 99999/' "$repo/enx-ui/src/a.ts"
commit_all edit
sed -n '3,12p' "$repo/enx-ui/src/b.ts" >>"$repo/enx-ui/src/b.ts"
commit_all append
run_check "$clone_commit"
expect_fail_naming 'enx-ui/src/a.ts:3-12 duplicates enx-ui/src/b.ts:32-41'

name="a clone in a test file fails"
new_repo
stmts Z 6 | wrapped A >"$repo/enx-ui/src/a.test.ts"
commit_all original
stmts Z 6 | wrapped B >"$repo/enx-ui/src/b.test.ts"
commit_all copy
run_check
expect_fail_naming enx-ui/src/a.test.ts enx-ui/src/b.test.ts

name="a clone wrapped in inline markers with reasons passes"
new_repo
stmts Z 6 | wrapped A >"$repo/enx-ui/src/a.test.ts"
commit_all original
{
  echo "// jscpd:ignore-start (fixture mirrors a.test.ts on purpose)"
  stmts Z 6 | wrapped B
  echo "// jscpd:ignore-end (end of the mirrored fixture)"
} >"$repo/enx-ui/src/b.test.ts"
commit_all marked
run_check
expect_pass

name="a clone after the closing marker still fails and names both files"
new_repo
{ stmts Z 6; stmts Q 6; } | wrapped A >"$repo/enx-ui/src/a.test.ts"
commit_all original
{
  echo "// jscpd:ignore-start (fixture mirrors a.test.ts on purpose)"
  stmts Z 6
  echo "// jscpd:ignore-end (end of the mirrored fixture)"
  stmts Q 6
} | wrapped B >"$repo/enx-ui/src/b.test.ts"
commit_all marked
run_check
expect_fail_naming enx-ui/src/a.test.ts:8-14 enx-ui/src/b.test.ts:10-16

name="editing the function name on the first line of both copies fails"
new_repo
clone_pair A
edit_first_line a.ts 's/workA/workAA/'
edit_first_line b.ts 's/workA/workAA/'
commit_all rename
run_check
expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts

name="a one-sided edit of a clone whose copies differ by a blank line passes"
new_repo
body A >"$repo/enx-ui/src/a.ts"
body A >"$repo/enx-ui/src/b.ts"
sed -i '10a\\' "$repo/enx-ui/src/a.ts"
commit_all clone
sed -i '21s/\* 19/* 99999/' "$repo/enx-ui/src/b.ts"
commit_all edit
run_check
expect_pass

# boundary_edit_both <name> <old first line> <new first line>: both copies
# start with the old first line, then both change it to the new one.
boundary_edit_both() {
  name=$1
  new_repo
  body AB >"$repo/enx-ui/src/a.ts"
  body AB >"$repo/enx-ui/src/b.ts"
  edit_first_line a.ts "s/.*/$2/"
  edit_first_line b.ts "s/.*/$2/"
  commit_all clone
  edit_first_line a.ts "s/.*/$3/"
  edit_first_line b.ts "s/.*/$3/"
  commit_all edit
  run_check
  expect_fail_naming enx-ui/src/a.ts enx-ui/src/b.ts
}

boundary_edit_both "shortening the first identifier of both copies fails" \
  'oldName(input: Record<string, number>): number {' \
  'Name(input: Record<string, number>): number {'
boundary_edit_both 'changing the first identifier from $Name to Name in both copies fails' \
  '$Name(input: Record<string, number>): number {' \
  'Name(input: Record<string, number>): number {'
boundary_edit_both 'reordering a + ++b into a++ + b in both copies fails' \
  'a + ++b + (input: Record<string, number>): number {' \
  'a++ + b + (input: Record<string, number>): number {'
boundary_edit_both 'changing the spaces inside a string literal in both copies fails' \
  'a("a b", input: Record<string, number>): number {' \
  'a("a  b", input: Record<string, number>): number {'

name="adding 'default' to one copy of 'export function' passes"
new_repo
clone_pair A
edit_first_line a.ts 's/export function/export default function/'
commit_all edit
run_check
expect_pass

# b gains a line that begins with '++ ' (a '+++ ' line in the diff) and then a
# one-sided edit that adds a line. A parser that loses the later hunk shifts
# the surviving fragment by one line, so it no longer fits the base clone.
name="a source line starting with '++ ' does not hide later hunks of its file"
new_repo
body A >"$repo/enx-ui/src/a.ts"
body A >"$repo/enx-ui/src/b.ts"
commit_all clone
sed -i '1i ++ seed' "$repo/enx-ui/src/b.ts"
sed -i '23a\  extraCall()' "$repo/enx-ui/src/b.ts"
sed -i '23s/\* 19/* 99999/' "$repo/enx-ui/src/b.ts"
commit_all edit
run_check
expect_pass

if [ "$failures" -ne 0 ]; then
  printf '%d test(s) failed\n' "$failures" >&2
  exit 1
fi
