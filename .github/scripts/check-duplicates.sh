#!/usr/bin/env bash
# Fails when a change adds duplicated code (usage: check-duplicates.sh [BASE],
# default origin/main). `task ci:duplicates` and .github/workflows/duplicates.yml
# call it, so both run the same pinned jscpd.
#
# What counts as new: jscpd scans a checkout of HEAD and a checkout of the
# merge-base of BASE and HEAD (both made with `git worktree`, so uncommitted
# files are never scanned). A clone is identified by its content (its
# fragment without whitespace), not by path or line number: a clone whose
# tokens are unchanged is the same clone after a line shift, and a clone that
# turns up more often than at the merge-base is new. jscpd 5.0.x has no
# --baseline-from-ref, so the comparison is done here.
#
# A new clone fails when at least one side is in `git diff --name-only
# BASE...HEAD`. A clone between exactly the two files of one PAIRS entry in
# check-copied-files.sh is dropped: those are deliberate copies that script
# keeps identical.
#
# Needs git, bash, node and npx (network access to fetch jscpd). Does not fetch;
# run `git fetch origin main` first when BASE is origin/main.
set -euo pipefail

JSCPD_VERSION=5.1.0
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
  git -C "$root" worktree remove --force "$tmp/base" >/dev/null 2>&1 || true
  git -C "$root" worktree prune >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# "original copy" pairs, read from the one list check-copied-files.sh keeps.
awk '/^PAIRS=\(/ { in_pairs = 1; next } in_pairs && /^\)/ { exit } in_pairs { gsub(/^[ \t]*"|"[ \t]*$/, ""); if (NF) print }' \
  "$script_dir/check-copied-files.sh" >"$tmp/pairs.txt"

git diff --name-only "$base_id...$head_id" >"$tmp/changed.txt"

scan() { # scan <checkout> <report dir>
  (cd "$1" && npx --yes "jscpd@$JSCPD_VERSION" \
    --min-lines "$MIN_LINES" --min-tokens "$MIN_TOKENS" \
    --format go,bash,javascript,jsx,typescript,tsx \
    --cross-formats js-ts \
    --pattern '{enx-api,enx-ui,enx-chrome}/**/*' \
    --ignore '**/node_modules/**,**/.next/**,**/dist/**,**/coverage/**,enx-ui/build/**,enx-chrome/build/**,enx-ui/pnpm-lock.yaml,enx-chrome/pnpm-lock.yaml,enx-api/go.sum,enx-ui/messages/**,enx-chrome/_locales/**,**/testdata/**' \
    --reporters json --output "$2" --silent --no-tips --no-colors . >/dev/null)
  [ -f "$2/jscpd-report.json" ] || die "jscpd wrote no report in $2"
}

git worktree add --detach --quiet "$tmp/head" "$head_id"
git worktree add --detach --quiet "$tmp/base" "$merge_base"
scan "$tmp/head" "$tmp/head-report"
scan "$tmp/base" "$tmp/base-report"

node - "$tmp/head-report/jscpd-report.json" "$tmp/base-report/jscpd-report.json" \
  "$tmp/changed.txt" "$tmp/pairs.txt" "${GITHUB_ACTIONS:-}" <<'JS'
const fs = require('fs')
const [headPath, basePath, changedPath, pairsPath, inActions] = process.argv.slice(2)
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).duplicates
const lines = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
const key = (d) => d.fragment.replace(/\s+/g, '')
const count = (clones) => {
  const m = new Map()
  for (const d of clones) m.set(key(d), (m.get(key(d)) || 0) + 1)
  return m
}
const head = read(headPath)
const baseCounts = count(read(basePath))
const headCounts = count(head)
const changed = new Set(lines(changedPath))
const pairSets = lines(pairsPath).map((l) => l.trim().split(/\s+/).sort().join('\n'))

const fresh = head.filter((d) => {
  if ((headCounts.get(key(d)) || 0) <= (baseCounts.get(key(d)) || 0)) return false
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
