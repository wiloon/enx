import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const workflow = readFileSync(
  '../.github/workflows/enx-chrome-release.yml',
  'utf8'
)
const steps = workflow.split(/^ {6}- /m).slice(1)
const indexOf = text => steps.findIndex(step => step.includes(text))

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
