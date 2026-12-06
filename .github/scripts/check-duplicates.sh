#!/usr/bin/env bash
# Fails when a change adds duplicated code (usage: check-duplicates.sh [BASE],
# default origin/main). `task ci:duplicates` and .github/workflows/duplicates.yml
# call it, so both run the same pinned jscpd.
#
# What counts as new: jscpd scans a checkout of HEAD (made with `git
# worktree`, so uncommitted files are never scanned) with --baseline-from-ref
# set to the merge-base of BASE and HEAD, and reports `isNew` for each clone.
# jscpd matches clones by a token fingerprint, not by path or line number,
# so a clone whose tokens are unchanged is the same clone. (jscpd 5.1.1 still
# treats a type-annotation-only edit of two .ts files as a new clone.)
# --fail-on-new-clones stays off: its exit status would skip the filters below.
#
# A new clone fails when at least one side is in `git diff --name-only
# BASE...HEAD`. A clone between exactly the two files of one PAIRS entry in
# check-copied-files.sh is dropped: those are deliberate copies that script
# keeps identical.
#
# Needs git, bash, node and npx (network access to fetch jscpd). Does not fetch;
# run `git fetch origin main` first when BASE is origin/main.
set -euo pipefail

JSCPD_VERSION=5.1.1
# Exact clones only. 20 lines / 120 tokens is below what a 30-line function of
# real statements gives and keeps `main` at a handful of known clones.
MIN_LINES=20
MIN_TOKENS=120

die() {
  echo "check-duplicates: $*" >&2
  exit 1
}

script_dir=$(cd "$(dirname "$0")" && pwd)
cd "$script_dir/../.."
root=$(pwd)

base="${1:-origin/main}"
base_id=$(git rev-parse --verify --quiet "${base}^{commit}") ||
  die "cannot resolve BASE '$base'. Fetch it first (git fetch origin main) or pass an existing ref."
head_id=$(git rev-parse --verify HEAD)
merge_base=$(git merge-base "$base_id" "$head_id") ||
  die "no merge-base between BASE '$base' and HEAD. Rebase or pick a related BASE."

tmp=$(mktemp -d "${TMPDIR:-/tmp}/check-duplicates.XXXXXX")
cleanup() {
  git -C "$root" worktree remove --force "$tmp/head" >/dev/null 2>&1 || true
  git -C "$root" worktree prune >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# "original copy" pairs, read from the one list check-copied-files.sh keeps.
awk '/^PAIRS=\(/ { in_pairs = 1; next } in_pairs && /^\)/ { exit } in_pairs { gsub(/^[ \t]*"|"[ \t]*$/, ""); if (NF) print }' \
  "$script_dir/check-copied-files.sh" >"$tmp/pairs.txt"

git diff --name-only "$base_id...$head_id" >"$tmp/changed.txt"

scan() { # scan <checkout> <report dir> <baseline ref>
  (cd "$1" && npx --yes "jscpd@$JSCPD_VERSION" \
    --baseline-from-ref "$3" \
    --min-lines "$MIN_LINES" --min-tokens "$MIN_TOKENS" \
    --format go,bash,javascript,jsx,typescript,tsx \
    --cross-formats js-ts \
    --pattern '{enx-api,enx-ui,enx-chrome}/**/*' \
    --ignore '**/node_modules/**,**/.next/**,**/dist/**,**/coverage/**,enx-ui/build/**,enx-chrome/build/**,enx-ui/pnpm-lock.yaml,enx-chrome/pnpm-lock.yaml,enx-api/go.sum,enx-ui/messages/**,enx-chrome/_locales/**,**/testdata/**' \
    --reporters json --output "$2" --silent --no-tips --no-colors . >/dev/null)
  [ -f "$2/jscpd-report.json" ] || die "jscpd wrote no report in $2"
}

git worktree add --detach --quiet "$tmp/head" "$head_id"
scan "$tmp/head" "$tmp/head-report" "$merge_base"

node - "$tmp/head-report/jscpd-report.json" \
  "$tmp/changed.txt" "$tmp/pairs.txt" "${GITHUB_ACTIONS:-}" <<'JS'
const fs = require('fs')
const [headPath, changedPath, pairsPath, inActions] = process.argv.slice(2)
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).duplicates
const lines = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
const head = read(headPath)
const changed = new Set(lines(changedPath))
const pairSets = lines(pairsPath).map((l) => l.trim().split(/\s+/).sort().join('\n'))

// jscpd sets isNew on one clone of a group of identical fragments, and with a
// higher multiplicity it may pick the old pair, not the one a change added. So
// every clone sharing a new clone's fragment counts as new; the changed-file
// filter below then drops the old pair.
const key = (d) => d.fragment.replace(/\s+/g, '')
const newKeys = new Set(head.filter((d) => d.isNew === true).map(key))

const fresh = head.filter((d) => {
  if (!newKeys.has(key(d))) return false
  const a = d.firstFile.name
  const b = d.secondFile.name
  if (!changed.has(a) && !changed.has(b)) return false
  return !pairSets.includes([a, b].sort().join('\n'))
})

const rule =
  'AGENTS.md "Reuse before you write": call the existing code where it lives or move it to the shared layer; do not copy it.'
for (const d of fresh) {
  const a = `${d.firstFile.name}:${d.firstFile.start}-${d.firstFile.end}`
  const b = `${d.secondFile.name}:${d.secondFile.start}-${d.secondFile.end}`
  const msg = `new duplicated code (${d.lines} lines, ${d.tokens} tokens): ${a} duplicates ${b}. ${rule}`
  if (inActions) console.log(`::error file=${d.firstFile.name},line=${d.firstFile.start},endLine=${d.firstFile.end}::${msg}`)
  else console.log(`error: ${msg}`)
}
if (fresh.length) {
  console.error(`check-duplicates: ${fresh.length} new clone(s)`)
  process.exit(1)
}
console.log(`check-duplicates: no new clones (${head.length} existing)`)
JS
