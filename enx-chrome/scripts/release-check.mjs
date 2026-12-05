#!/usr/bin/env node
/**
 * Release check (ADR-110): list the open `needs-verify` issues of wiloon/enx.
 * Any open issue blocks a production tag (`v*` or `chrome-v*`) unless the
 * owner has reviewed the list and decided to proceed.
 *
 *   node scripts/release-check.mjs      # or: task release:check
 *
 * As a CLI it exits non-zero for open issues (FORCE does not change that) and
 * for a failed lookup. release.mjs imports checkNeedsVerify and decides about
 * FORCE itself; a failed lookup is never overridable.
 */

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = 'wiloon/enx'
const LABEL = 'needs-verify'
const DAY_MS = 24 * 60 * 60 * 1000

export class ReleaseCheckError extends Error {}

function lookupFailed(detail) {
  return new ReleaseCheckError(`release check failed: ${detail}`)
}

// Run `gh` and return stdout. `gh api --paginate` exits non-zero when any page
// fails, so a failed later page fails the whole lookup.
function runGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8' })
  if (r.error) {
    const why =
      r.error.code === 'ENOENT' ? '`gh` is not installed or not on PATH' : r.error.message
    throw lookupFailed(why)
  }
  if (r.status !== 0) {
    const detail = (r.stderr || r.stdout || '').trim()
    throw lookupFailed(`gh exited with status ${r.status}${detail ? `: ${detail}` : ''}`)
  }
  return r.stdout
}

// `--slurp` yields an array of pages; accept a flat array of issues as well.
function parseIssues(output) {
  let data
  try {
    data = JSON.parse(output)
  } catch {
    throw lookupFailed('gh returned output that is not JSON')
  }
  if (!Array.isArray(data)) throw lookupFailed('gh returned a non-array response')
  const items = data.flatMap(entry => (Array.isArray(entry) ? entry : [entry]))
  const issues = []
  for (const item of items) {
    if (item === null || typeof item !== 'object') {
      throw lookupFailed('gh returned an incomplete issue entry')
    }
    if (item.pull_request) continue
    const created = Date.parse(item.created_at)
    if (
      !Number.isInteger(item.number) ||
      typeof item.title !== 'string' ||
      typeof item.html_url !== 'string' ||
      Number.isNaN(created)
    ) {
      throw lookupFailed('gh returned an incomplete issue entry')
    }
    issues.push({ number: item.number, title: item.title, url: item.html_url, created })
  }
  return issues
}

/**
 * Open needs-verify issues, pull requests excluded, with whole 24-hour ages.
 * Throws ReleaseCheckError when the lookup fails.
 */
export function checkNeedsVerify({ now = Date.now() } = {}) {
  const output = runGh([
    'api',
    '--paginate',
    '--slurp',
    `repos/${REPO}/issues?state=open&labels=${LABEL}&per_page=100`,
  ])
  return parseIssues(output).map(i => ({
    number: i.number,
    title: i.title,
    url: i.url,
    ageDays: Math.max(0, Math.floor((now - i.created) / DAY_MS)),
  }))
}

export function formatIssues(issues) {
  const lines = [`${issues.length} open ${LABEL} issue(s) in ${REPO}:`]
  for (const i of issues) {
    lines.push(`  #${i.number} ${i.title} (${i.ageDays} days old) ${i.url}`)
  }
  return lines.join('\n')
}

// RELEASE_CHECK_NOW (ISO date) fixes the clock for tests.
export function clockFromEnv(env = process.env) {
  const fixed = env.RELEASE_CHECK_NOW ? Date.parse(env.RELEASE_CHECK_NOW) : NaN
  return Number.isNaN(fixed) ? Date.now() : fixed
}

function main() {
  let issues
  try {
    issues = checkNeedsVerify({ now: clockFromEnv() })
  } catch (error) {
    if (!(error instanceof ReleaseCheckError)) throw error
    console.error(error.message)
    process.exit(1)
  }
  if (issues.length === 0) {
    console.log(`Release check: no open ${LABEL} issues.`)
    return
  }
  console.log(formatIssues(issues))
  process.exit(1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
