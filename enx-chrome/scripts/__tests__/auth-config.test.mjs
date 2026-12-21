import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveBuildTarget, stampedEnv } from '../../src/config/targets.ts'
import { decodeAuthConfig } from '../../src/lib/auth/config.ts'
import { buildManifest } from '../../src/config/manifest.ts'
import { readFileSync } from 'node:fs'

const base = JSON.parse(
  readFileSync(new URL('../../manifest.json', import.meta.url))
)
test('Logto fixture stamps matching configuration and manifest access', () => {
  const target = resolveBuildTarget('logto-fixture', {
    VITE_LOGTO_ENDPOINT: 'https://login.example.com',
    VITE_LOGTO_APP_ID: 'example-app',
    VITE_LOGTO_RESOURCE: 'https://api.example.com',
  })
  const stamp = stampedEnv(target)
  assert.deepEqual(
    decodeAuthConfig(key => stamp[key]),
    target.auth
  )
  assert.equal(stamp.VITE_AUTH_PROVIDER, 'logto')
  assert.equal(stamp.VITE_LOGTO_ENDPOINT, 'https://login.example.com')
  assert.equal(stamp.VITE_LOGTO_APP_ID, 'example-app')
  assert.equal(stamp.VITE_LOGTO_RESOURCE, 'https://api.example.com')
  const manifest = buildManifest(base, target, '1.0.0')
  assert.ok(manifest.permissions.includes('identity'))
  assert.ok(!manifest.permissions.includes('cookies'))
  assert.ok(manifest.host_permissions.includes('https://login.example.com/*'))
  assert.ok(!manifest.host_permissions.some(host => host.includes('clerk')))
})

for (const [mode, key, invalid] of [
  ['production', 'VITE_CLERK_PUBLISHABLE_KEY', 'invalid'],
  ['production', 'VITE_CLERK_SYNC_HOST', 'file:///tmp'],
  ['logto-fixture', 'VITE_LOGTO_ENDPOINT', 'not-a-url'],
  ['logto-fixture', 'VITE_LOGTO_APP_ID', ' '],
  ['logto-fixture', 'VITE_LOGTO_RESOURCE', 'not-a-url'],
]) {
  test(`rejects missing or invalid ${key} in build and runtime config`, () => {
    for (const value of ['', invalid]) {
      assert.throws(
        () => resolveBuildTarget(mode, { [key]: value }),
        new RegExp(key)
      )
      const stamp = stampedEnv(resolveBuildTarget(mode, {}))
      assert.throws(
        () => decodeAuthConfig(name => (name === key ? value : stamp[name])),
        new RegExp(key)
      )
    }
    const stamp = stampedEnv(resolveBuildTarget(mode, {}))
    assert.throws(
      () => decodeAuthConfig(name => (name === key ? undefined : stamp[name])),
      new RegExp(key)
    )
  })
}

test('Clerk stamp decodes and keeps Clerk permissions', () => {
  const target = resolveBuildTarget('production', {})
  const stamp = stampedEnv(target)
  assert.deepEqual(
    decodeAuthConfig(key => stamp[key]),
    target.auth
  )
  const manifest = buildManifest(base, target, '1.0.0')
  assert.ok(manifest.permissions.includes('cookies'))
  assert.ok(!manifest.permissions.includes('identity'))
  assert.ok(manifest.host_permissions.includes('https://clerk.catglish.com/*'))
})
