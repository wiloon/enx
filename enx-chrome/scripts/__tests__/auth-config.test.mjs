import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveBuildTarget, stampedEnv } from '../../src/config/targets.ts'
import { decodeAuthConfig } from '../../src/lib/auth/config.ts'
import { buildManifest, extensionId } from '../../src/config/manifest.ts'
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
  assert.equal(manifest.key, base.key)
  assert.equal(extensionId(manifest.key), 'combdcldlodkikjfhjbdbogjlfmnbjkf')
})

const cnEnv = JSON.parse(
  readFileSync(new URL('../cn-build-fixture.json', import.meta.url))
)
const cnModes = ['production-cn', 'homelab-cn']

for (const mode of cnModes) {
  test(`rejects ${mode} selection under a global build mode`, () => {
    assert.throws(() => resolveBuildTarget('production', { ...cnEnv, VITE_ENV: mode }), /VITE_ENV/)
  })

  test(`${mode} uses only trimmed CN inputs`, () => {
    const target = resolveBuildTarget(mode, {
      ...Object.fromEntries(Object.entries(cnEnv).map(([key, value]) => [key, ` ${value} `])),
      VITE_API_BASE_URL: 'https://global.example.com',
      VITE_FRONTEND_BASE_URL: 'https://global.example.com',
      VITE_ENX_UI_ORIGINS: 'https://global.example.com',
      VITE_CONTENT_SCRIPT_ORIGINS: 'https://global.example.com',
      VITE_AUTH_PROVIDER: 'clerk',
      VITE_CLERK_PUBLISHABLE_KEY: 'invalid',
      VITE_LOGTO_ENDPOINT: 'invalid',
      VITE_LOGTO_APP_ID: 'global',
      VITE_LOGTO_RESOURCE: 'invalid',
    })
    const stamp = stampedEnv(target)
    assert.equal(stamp.VITE_ENV, mode)
    assert.equal(stamp.VITE_API_BASE_URL, cnEnv.VITE_CN_API_BASE_URL)
    assert.equal(stamp.VITE_FRONTEND_BASE_URL, cnEnv.VITE_CN_FRONTEND_BASE_URL)
    assert.equal(stamp.VITE_ENX_UI_ORIGINS, cnEnv.VITE_CN_FRONTEND_BASE_URL)
    assert.deepEqual(target.contentScriptOrigins, [])
    assert.deepEqual(decodeAuthConfig(key => stamp[key]), {
      provider: 'logto',
      endpoint: cnEnv.VITE_CN_LOGTO_ENDPOINT,
      appId: cnEnv.VITE_CN_LOGTO_APP_ID,
      resource: cnEnv.VITE_CN_LOGTO_RESOURCE,
    })
    assert.equal(stamp.VITE_CLERK_PUBLISHABLE_KEY, undefined)
  })

  test(`${mode} normalizes the API base URL for requests and permissions`, () => {
    const target = resolveBuildTarget(mode, {
      ...cnEnv,
      VITE_CN_API_BASE_URL: 'HTTPS://API.CN.EXAMPLE.COM/service///',
    })
    assert.equal(stampedEnv(target).VITE_API_BASE_URL, 'https://api.cn.example.com/service')
    assert.ok(buildManifest(base, target, '1.0.0').host_permissions.includes('https://api.cn.example.com/service/*'))
  })

  test(`${mode} rejects invalid inputs and conflicting selection`, () => {
    for (const key of Object.keys(cnEnv)) {
      for (const value of [undefined, ' ']) {
        assert.throws(() => resolveBuildTarget(mode, { ...cnEnv, [key]: value }), new RegExp(key))
      }
      if (key !== 'VITE_CN_LOGTO_APP_ID') {
        assert.throws(() => resolveBuildTarget(mode, { ...cnEnv, [key]: 'invalid' }), new RegExp(key))
      }
      if (key.endsWith('URL') || key.endsWith('ENDPOINT') || key.endsWith('RESOURCE')) {
        for (const value of ['https://user:pass@example.com', 'ftp://example.com', 'https:example.com', 'https://example.com?query', 'https://example.com#fragment']) {
          assert.throws(() => resolveBuildTarget(mode, { ...cnEnv, [key]: value }), new RegExp(key))
        }
      }
    }
    for (const suffix of ['/path', '/path/..', '?query', '#fragment']) {
      assert.throws(() => resolveBuildTarget(mode, { ...cnEnv, VITE_CN_FRONTEND_BASE_URL: cnEnv.VITE_CN_FRONTEND_BASE_URL + suffix }), /VITE_CN_FRONTEND_BASE_URL/)
    }
    for (const value of ['', 'unknown', 'prod', ...cnModes.filter(name => name !== mode)]) {
      assert.throws(() => resolveBuildTarget(mode, { ...cnEnv, VITE_ENV: value }), /VITE_ENV/)
    }
    assert.equal(resolveBuildTarget(mode, { ...cnEnv, VITE_ENV: mode }).name, mode)
  })
}

for (const [mode, suffix] of [['production-cn', ' (CN)'], ['homelab-cn', ' (Lab CN)']]) {
  test(`${mode} manifest has a distinct stable ID and CN access`, () => {
    const manifest = buildManifest(base, resolveBuildTarget(mode, cnEnv), '1.0.0')
    assert.equal(manifest.key, cnEnv.VITE_CN_MANIFEST_KEY)
    assert.equal(extensionId(manifest.key), 'fhmimpmfegcbcabomegoemajcppelidi')
    assert.notEqual(extensionId(manifest.key), extensionId(base.key))
    assert.equal(manifest.name, base.name + suffix)
    assert.ok(manifest.permissions.includes('identity'))
    assert.ok(!manifest.permissions.includes('cookies'))
    const site = cnEnv.VITE_CN_FRONTEND_BASE_URL + '/*'
    assert.deepEqual(manifest.externally_connectable.matches, [site])
    assert.ok(manifest.content_scripts[0].matches.includes(site))
    assert.deepEqual(manifest.host_permissions.sort(), [
      site, cnEnv.VITE_CN_API_BASE_URL + '/*', cnEnv.VITE_CN_LOGTO_ENDPOINT + '/*',
    ].sort())
    assert.throws(() => buildManifest(base, resolveBuildTarget(mode, {
      ...cnEnv, VITE_CN_MANIFEST_KEY: base.key,
    }), '1.0.0'), /VITE_CN_MANIFEST_KEY/)
  })
}
