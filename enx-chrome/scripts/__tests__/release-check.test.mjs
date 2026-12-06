import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const scripts = dirname(dirname(fileURLToPath(import.meta.url)))
const CLI = join(scripts, 'release-check.mjs')
const RELEASE = join(scripts, 'release.mjs')
const NOW = '2026-12-10T12:00:00Z'

const issue = (number, title, created_at, extra = {}) => ({
  number,
  title,
  created_at,
  html_url: `https://github.com/wiloon/enx/issues/${number}`,
  ...extra,
})
const PAGE1 = [
  issue(1483, 'Verify HomeLab UI', '2026-12-08T12:00:01Z'), // 1 day 23h59m59s
  issue(1490, 'A pull request', '2026-12-01T00:00:00Z', { pull_request: {} }),
]
const PAGE2 = [issue(1400, 'Later page item', '2026-11-30T12:00:00Z')] // 10 days

// A sandbox with fake `gh` and `git` executables first on PATH. Both log
// their arguments; the fake git executes nothing.
function sandbox(t, { gh = 'ok', first = [], paged } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'enx-release-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = (name, data) => {
    writeFileSync(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data))
    return join(dir, name)
  }
  const ghScript = `#!/bin/sh
echo "$@" >> "${dir}/gh.log"
case "$FAKE_GH" in
  missing-auth) echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2; exit 4;;
  network) echo "gh: error connecting to api.github.com" >&2; exit 1;;
esac
case " $* " in
  *" --paginate "*) cat "${dir}/paged.json";;
  *) cat "${dir}/first.json";;
esac
[ "$FAKE_GH" = "later-page-fails" ] && { echo "gh: HTTP 502" >&2; exit 1; }
exit 0
`
  const gitScript = `#!/bin/sh
echo "$@" >> "${dir}/git.log"
case "$1" in
  rev-parse) echo abc1234;;
  log) echo "subject";;
esac
exit 0
`
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'gh'), ghScript)
  writeFileSync(join(dir, 'bin', 'git'), gitScript)
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  chmodSync(join(dir, 'bin', 'git'), 0o755)
  out('first.json', first)
  out('paged.json', paged ?? [first])
  return {
    dir,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      FAKE_GH: gh,
      RELEASE_CHECK_NOW: NOW,
    },
    log: name => {
      const p = join(dir, name)
      return existsSync(p) ? readFileSync(p, 'utf8') : ''
    },
  }
}

function run(file, args, { env, extraEnv = {} }) {
  return spawnSync(process.execPath, [file, ...args], {
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
  })
}

test('empty queue exits zero and queries open needs-verify issues in wiloon/enx, paginated', t => {
  const sb = sandbox(t)
  const r = run(CLI, [], sb)
  assert.equal(r.status, 0, r.stderr)
  const call = sb.log('gh.log')
  assert.match(call, /--paginate/)
  assert.match(call, /repos\/wiloon\/enx\/issues/)
  assert.match(call, /labels=needs-verify/)
  assert.match(call, /state=open/)
})

test('open issues fail even with FORCE=true and list number, title, whole-day age and URL; pull requests are dropped; later pages are followed', t => {
  const sb = sandbox(t, { first: PAGE1, paged: [PAGE1, PAGE2] })
  const r = run(CLI, [], { ...sb, extraEnv: { FORCE: 'true' } })
  assert.notEqual(r.status, 0)
  const text = r.stdout
  assert.match(text, /#1483 .*Verify HomeLab UI.*\b1 days?\b.*https:\/\/github\.com\/wiloon\/enx\/issues\/1483/)
  assert.match(text, /#1400 .*Later page item.*\b10 days?\b.*https:\/\/github\.com\/wiloon\/enx\/issues\/1400/)
  assert.doesNotMatch(text, /1490|A pull request/)
})

for (const mode of ['missing-auth', 'network', 'later-page-fails']) {
  test(`gh failure (${mode}) prints a release-check diagnostic and exits non-zero`, t => {
    const sb = sandbox(t, { gh: mode, first: PAGE1, paged: [PAGE1, PAGE2] })
    const r = run(CLI, [], sb)
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /release check/i)
  })
}

test('missing gh prints a diagnostic and exits non-zero', t => {
  const sb = sandbox(t)
  const r = run(CLI, [], {
    env: { PATH: '/nonexistent', RELEASE_CHECK_NOW: NOW },
  })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /release check/i)
  assert.match(r.stderr, /gh/)
  assert.ok(sb)
})

for (const [name, body] of [
  ['non-JSON', 'not json'],
  ['non-array', '{"message":"x"}'],
  ['incomplete item', '[{"number":1}]'],
]) {
  test(`malformed output (${name}) prints a diagnostic and exits non-zero`, t => {
    const sb = sandbox(t, { first: [], paged: body })
    const r = run(CLI, [], sb)
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /release check/i)
  })
}

test('release.mjs: open items without FORCE print the list and never call git', t => {
  const sb = sandbox(t, { paged: [PAGE1, PAGE2] })
  const r = run(RELEASE, ['9.9.9'], sb)
  assert.notEqual(r.status, 0)
  assert.match(r.stdout, /#1483/)
  assert.equal(sb.log('git.log'), '')
})

test('release.mjs: FORCE=true prints the list before git and tags and pushes', t => {
  const sb = sandbox(t, { paged: [PAGE1, PAGE2] })
  const r = run(RELEASE, ['9.9.9'], { ...sb, extraEnv: { FORCE: 'true' } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /#1400/)
  const git = sb.log('git.log')
  assert.match(git, /tag -a chrome-v9\.9\.9 origin\/main/)
  assert.match(git, /push origin chrome-v9\.9\.9/)
  assert.ok(r.stdout.indexOf('#1400') < r.stdout.indexOf('Tagging origin/main'))
})

test('release.mjs: empty queue proceeds without FORCE with exactly one lookup', t => {
  const sb = sandbox(t)
  const r = run(RELEASE, ['9.9.9'], sb)
  assert.equal(r.status, 0, r.stderr)
  assert.match(sb.log('git.log'), /push origin chrome-v9\.9\.9/)
  assert.equal(sb.log('gh.log').split('\n').filter(Boolean).length, 1)
})

test('release.mjs: failed query blocks even with FORCE=true, before git', t => {
  const sb = sandbox(t, { gh: 'network' })
  const r = run(RELEASE, ['9.9.9'], { ...sb, extraEnv: { FORCE: 'true' } })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /release check/i)
  assert.equal(sb.log('git.log'), '')
})

test('release.mjs: an invalid version fails before any lookup', t => {
  const sb = sandbox(t)
  const r = run(RELEASE, ['nope'], sb)
  assert.notEqual(r.status, 0)
  assert.equal(sb.log('gh.log'), '')
})
