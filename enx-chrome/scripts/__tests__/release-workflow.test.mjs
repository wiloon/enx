import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfigFromFile, loadEnv } from 'vite'

const workflow = readFileSync(
  '../.github/workflows/enx-chrome-release.yml',
  'utf8'
)
const steps = workflow.split(/^ {6}- /m).slice(1)
const indexOf = text => steps.findIndex(step => step.includes(text))
const runScript = (index, cwd, prefix = '') => {
  const script = steps[index].split('run: |\n')[1].replace(/^ {10}/gm, '')
  return spawnSync('bash', ['-e', '-c', prefix + script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REF_NAME: 'chrome-v1.2.3' },
  })
}
const downloadZip = 'dist-webstore/catglish-1.2.3.zip'
const storeZip = 'dist-webstore/catglish-1.2.3-webstore.zip'

function releaseFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'chrome-release-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'dist-webstore'))
  for (const name of ['manifest.json', 'bundle.js.map']) {
    writeFileSync(join(cwd, name), '{}')
  }
  for (const archive of [downloadZip, storeZip]) {
    execFileSync('zip', [archive, 'manifest.json'], { cwd })
  }
  return cwd
}

const READING_FLAGS = [
  'VITE_PINNED_SENTENCES_ENABLED',
  'VITE_READING_POSITIONS_ENABLED',
]

test('the Sentry DSN and token are set on the package:prod step only', () => {
  for (const key of ['VITE_SENTRY_DSN', 'SENTRY_AUTH_TOKEN']) {
    assert.equal(workflow.split(`${key}:`).length - 1, 1, `${key} set once`)
    assert.equal(steps.filter(step => step.includes(`${key}:`)).length, 1)
  }
  const packageStep = steps[indexOf('pnpm package:prod')]
  assert.match(
    packageStep,
    /VITE_SENTRY_DSN: \$\{\{ vars\.ENX_CHROME_SENTRY_DSN \}\}/
  )
  assert.match(
    packageStep,
    /SENTRY_AUTH_TOKEN: \$\{\{ secrets\.SENTRY_AUTH_TOKEN \}\}/
  )
})

test('the release step rejects source maps in either archive before publication', t => {
  const check = indexOf('unzip -Z1')
  assert.ok(check > indexOf('pnpm package:prod'))
  assert.ok(check < indexOf('gh release create'))
  const cwd = releaseFixture(t)
  const clean = runScript(check, cwd)
  assert.equal(clean.status, 0, clean.stderr)
  for (const archive of [downloadZip, storeZip]) {
    execFileSync('zip', [archive, 'bundle.js.map'], { cwd })
    const rejected = runScript(check, cwd)
    assert.equal(rejected.status, 1, archive)
    assert.ok(rejected.stdout.includes(archive), rejected.stdout)
    execFileSync('zip', ['-d', archive, 'bundle.js.map'], { cwd })
  }
})

test('the release publishes both ZIPs and a fresh checksum of the unpacked ZIP', t => {
  const cwd = releaseFixture(t)
  writeFileSync(join(cwd, `${downloadZip}.sha256`), 'stale checksum')
  const published = runScript(
    indexOf('gh release create'),
    cwd,
    'gh() { printf "%s\\n" "$@"; }\n'
  )
  assert.equal(published.status, 0, published.stderr)
  assert.deepEqual(published.stdout.split('\n').slice(0, 6), [
    'release',
    'create',
    'chrome-v1.2.3',
    downloadZip,
    storeZip,
    `${downloadZip}.sha256`,
  ])
  assert.equal(
    execFileSync('sha256sum', ['-c', 'catglish-1.2.3.zip.sha256'], {
      cwd: join(cwd, 'dist-webstore'),
      encoding: 'utf8',
    }),
    'catglish-1.2.3.zip: OK\n'
  )
})

test('the tagged package:prod release path leaves both reading feature flags off', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  const packageStep = steps[indexOf('pnpm package:prod')]
  for (const key of READING_FLAGS) {
    assert.doesNotMatch(workflow, new RegExp(key))
    assert.doesNotMatch(packageStep, new RegExp(key))
    assert.doesNotMatch(scripts['package:prod'], new RegExp(key))
    assert.doesNotMatch(scripts['build:prod'], new RegExp(key))
    assert.doesNotMatch(scripts['build:prod-cn'], new RegExp(key))
  }
  const saved = Object.fromEntries(READING_FLAGS.map(k => [k, process.env[k]]))
  try {
    for (const key of READING_FLAGS) delete process.env[key]
    for (const mode of ['production', 'production-cn']) {
      const env = loadEnv(mode, process.cwd(), '')
      for (const key of READING_FLAGS) {
        assert.notEqual(
          env[key],
          'true',
          `${key} must be off in ${mode} release builds`
        )
      }
    }
  } finally {
    for (const key of READING_FLAGS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
})

test('the E2E build explicitly enables pins and reading positions', async () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.match(scripts['build:e2e'], /\bVITE_PINNED_SENTENCES_ENABLED=true\b/)
  const previous = process.env.ENX_E2E_BUILD
  process.env.ENX_E2E_BUILD = '1'
  try {
    const result = await loadConfigFromFile({
      command: 'build',
      mode: 'development',
    })
    assert.equal(
      result?.config.define?.['import.meta.env.VITE_READING_POSITIONS_ENABLED'],
      JSON.stringify('true')
    )
  } finally {
    if (previous === undefined) delete process.env.ENX_E2E_BUILD
    else process.env.ENX_E2E_BUILD = previous
  }
})
