import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadConfigFromFile, loadEnv } from 'vite'

const workflow = readFileSync(
  '../.github/workflows/enx-chrome-release.yml',
  'utf8'
)
const steps = workflow.split(/^ {6}- /m).slice(1)
const indexOf = text => steps.findIndex(step => step.includes(text))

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

test('an unzip -Z1 check for .map entries sits between package:prod and gh release create', () => {
  const check = indexOf('unzip -Z1')
  assert.ok(check > indexOf('pnpm package:prod'))
  assert.ok(check < indexOf('gh release create'))
  assert.match(steps[check], /\.map/)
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
