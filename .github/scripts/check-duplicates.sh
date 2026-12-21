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
# Exact clones only, at the 5 lines / 50 tokens baton uses (wiloon/baton#597).
# A clone that should stay is wrapped in jscpd:ignore-start/-end markers.
MIN_LINES=5
MIN_TOKENS=50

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

scan() { # scan <checkout> <report dir> <baseline ref> [cross formats]
  (cd "$1" && npx --yes "jscpd@$JSCPD_VERSION" \
    --baseline-from-ref "$3" \
    --min-lines "$MIN_LINES" --min-tokens "$MIN_TOKENS" \
    --format go,bash,javascript,jsx,typescript,tsx \
    --cross-formats "${4:-js-ts}" \
    --pattern '{enx-api,enx-ui,enx-chrome}/**/*' \
    --ignore '**/node_modules/**,**/.next/**,**/dist/**,**/coverage/**,enx-ui/build/**,enx-chrome/build/**,enx-ui/pnpm-lock.yaml,enx-chrome/pnpm-lock.yaml,enx-api/go.sum,enx-ui/messages/**,enx-chrome/_locales/**,**/testdata/**' \
    --reporters json --output "$2" --silent --no-tips --no-colors . >/dev/null)
  [ -f "$2/jscpd-report.json" ] || die "jscpd wrote no report in $2"
}

git worktree add --detach --quiet "$tmp/head" "$head_id"
scan "$tmp/head" "$tmp/head-report" "$merge_base"

# The merge-base scan at the same thresholds, and the line-level diff, let the
# filter below recognise the surviving pieces of an old clone after a one-sided
# edit (see "surviving fragments").
git worktree add --detach --quiet "$tmp/base" "$merge_base"
scan "$tmp/base" "$tmp/base-report" "$merge_base"
# The JS/TS comparison removes TypeScript declarations. In a file of distinct
# exported interfaces this can leave a long run of identical export tokens.
# Verify overlapping TypeScript self-matches with the scanner's unstripped
# TypeScript token stream, at the same thresholds.
scan "$tmp/head" "$tmp/head-exact" "$merge_base" 'typescript,tsx;javascript,jsx'
scan "$tmp/base" "$tmp/base-exact" "$merge_base" 'typescript,tsx;javascript,jsx'
git diff --no-renames --no-color -U0 "$merge_base" "$head_id" >"$tmp/line-diff.txt"

node - "$tmp/head-report/jscpd-report.json" \
  "$tmp/changed.txt" "$tmp/pairs.txt" "${GITHUB_ACTIONS:-}" \
  "$tmp/base-report/jscpd-report.json" "$tmp/line-diff.txt" "$tmp/head" "$tmp/base" \
  "$tmp/head-exact/jscpd-report.json" "$tmp/base-exact/jscpd-report.json" <<'JS'
const fs = require('fs')
const [headPath, changedPath, pairsPath, inActions, basePath, diffPath, headDir, baseDir, exactHeadPath, exactBasePath] =
  process.argv.slice(2)
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).duplicates
const lines = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
const overlappingTypescript = (d) => {
  const a = d.firstFile
  const b = d.secondFile
  return a.name === b.name && /\.tsx?$/.test(a.name) &&
    a.startLoc.position < b.endLoc.position && b.startLoc.position < a.endLoc.position
}
const normalizedHead = read(headPath)
const head = normalizedHead.filter((d) => !overlappingTypescript(d))
const normalizedBase = read(basePath)
const exactHead = read(exactHeadPath)
const exactBase = read(exactBasePath)
const headSuspects = normalizedHead.filter(overlappingTypescript)
const baseSuspects = normalizedBase.filter(overlappingTypescript)
// Look for exact copies anywhere within the reported source span. The stripped
// report may have swallowed a real independent clone inside that span.
const inSuspectSpan = (d, suspects) => suspects.some((s) => {
  const start = Math.min(s.firstFile.startLoc.position, s.secondFile.startLoc.position)
  const end = Math.max(s.firstFile.endLoc.position, s.secondFile.endLoc.position)
  return [d.firstFile, d.secondFile].every((o) =>
    o.name === s.firstFile.name && o.startLoc.position < end && o.endLoc.position > start)
})
const baseDups = [
  ...normalizedBase.filter((d) => !overlappingTypescript(d)),
  ...exactBase.filter((d) => inSuspectSpan(d, baseSuspects)),
]

// Surviving fragments: a one-sided edit in the middle of an old clone splits
// it into two shorter clones that jscpd reports as new. A head clone is such a
// piece when both occurrences map, line for line through the diff, onto the
// corresponding occurrences of one merge-base clone. Interior lines must be
// unchanged and contiguous in the base; the first and last line may be the
// edited ones (the match ends mid-line there), so the base range is
// extrapolated from the interior. A new file, an appended copy or an edit
// applied to both sides has changed interior lines and is never suppressed.
const hunks = new Map()
{
  let file = null
  let inHeader = false // between "diff --git" and the first hunk of a file
  for (const l of fs.readFileSync(diffPath, 'utf8').split('\n')) {
    if (l.startsWith('diff --git ')) {
      inHeader = true
      file = null
      continue
    }
    if (inHeader && l.startsWith('+++ ')) {
      file = l.startsWith('+++ b/') ? l.slice(6) : null
      continue
    }
    if (l.startsWith('@@')) inHeader = false
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)
    if (m && file) {
      if (!hunks.has(file)) hunks.set(file, [])
      hunks.get(file).push({
        oldCount: m[2] === undefined ? 1 : +m[2],
        newStart: +m[3],
        newCount: m[4] === undefined ? 1 : +m[4],
      })
    }
  }
}
const toBase = (file, n) => {
  let delta = 0
  for (const h of hunks.get(file) || []) {
    if (h.newCount > 0 && n >= h.newStart && n < h.newStart + h.newCount) return null
    if ((h.newCount > 0 ? h.newStart + h.newCount - 1 : h.newStart) < n) delta += h.oldCount - h.newCount
  }
  return n + delta
}
const baseRange = (o) => {
  let prev = null
  for (let n = o.start + 1; n < o.end; n++) {
    const b = toBase(o.name, n)
    if (b === null || (prev !== null && b !== prev + 1)) return null
    prev = b
  }
  if (prev === null) return null
  return { name: o.name, first: prev - (o.end - o.start - 2) - 1, last: prev + 1 }
}
// Tokens, not characters: dropping whitespace would glue "export" to
// "function" and make "a + ++b" read the same as "a++ + b". A quoted
// literal is one token, so spaces inside it still count.
const TOKEN =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[A-Za-z0-9_$]+|>>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<|>>|\*\*|\?\.|[^\s]/g
const matched = (dir, o) => {
  try {
    const text = fs.readFileSync(`${dir}/${o.name}`, 'utf8')
    return text.slice(o.startLoc.position, o.endLoc.position).match(TOKEN) || []
  } catch {
    return null
  }
}
const survivesFromBase = (d, baseline) => {
  const x = baseRange(d.firstFile)
  const y = baseRange(d.secondFile)
  if (!x || !y) return false
  const fits = (r, o) => r.name === o.name && r.first >= o.start && r.last <= o.end
  // The first and last lines are only partly matched, so line offsets say
  // nothing about token positions (a blank line in one base copy shifts them).
  // The matched tokens of each head occurrence (cut at jscpd's start/end
  // positions) must instead be a run of the matching base occurrence's tokens:
  // an edit applied to both sides, even on a boundary line, adds tokens the
  // base clone lacks.
  const matches = (dir, o, baseDir, p) => {
    const h = matched(dir, o)
    const b = matched(baseDir, p)
    if (h === null || b === null || h.length === 0) return false
    // The head tokens must be a run of whole base tokens, in order.
    for (let i = 0; i + h.length <= b.length; i++) {
      if (h.every((t, k) => b[i + k] === t)) return true
    }
    return false
  }
  return baseline.some((b) =>
    [[b.firstFile, b.secondFile], [b.secondFile, b.firstFile]].some(
      ([p, q]) =>
        fits(x, p) &&
        fits(y, q) &&
        matches(headDir, d.firstFile, baseDir, p) &&
        matches(headDir, d.secondFile, baseDir, q),
    ),
  )
}
const changed = new Set(lines(changedPath))
const pairSets = lines(pairsPath).map((l) => l.trim().split(/\s+/).sort().join('\n'))

// jscpd sets isNew on one clone of a group of identical fragments, and with a
// higher multiplicity it may pick the old pair, not the one a change added. So
// every clone sharing a new clone's fragment counts as new; the changed-file
// filter below then drops the old pair.
const key = (d) => d.fragment.replace(/\s+/g, '')
const newClones = (reports, baseline) => {
  const newKeys = new Set(reports.filter((d) => d.isNew === true).map(key))
  return reports.filter((d) => {
    if (!newKeys.has(key(d))) return false
    const a = d.firstFile.name
    const b = d.secondFile.name
    if (!changed.has(a) && !changed.has(b)) return false
    if (pairSets.includes([a, b].sort().join('\n'))) return false
    return !survivesFromBase(d, baseline)
  })
}
const fresh = [
  ...newClones(head, baseDups),
  ...newClones(exactHead, exactBase).filter((d) => inSuspectSpan(d, headSuspects)),
]

const rule =
  'AGENTS.md "Reuse before you write": call the existing code where it lives or move it to the shared layer; do not copy it. ' +
  'If the copy must stay, wrap only its new occurrence in `jscpd:ignore-start (reason)` and `jscpd:ignore-end (reason)` comments: ' +
  'give the reason in each marker comment and keep the range as narrow as the copied code.'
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
