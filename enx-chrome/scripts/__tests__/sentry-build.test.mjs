import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  sentryDefine,
  sentryUploadConfig,
} from '../../src/config/sentryBuildConfig.ts'
import { TAG_PREFIX } from '../../src/config/version.ts'

test('define encodes a DSN as quoted source and enables Sentry', () => {
  assert.deepEqual(sentryDefine({ dsn: 'https://k@o.io/1', enabled: true }), {
    'import.meta.env.VITE_SENTRY_DSN': '"https://k@o.io/1"',
    __SENTRY_ENABLED__: 'true',
  })
})

test('define encodes no DSN as the undefined token and disables Sentry', () => {
  assert.deepEqual(sentryDefine({ dsn: undefined, enabled: false }), {
    'import.meta.env.VITE_SENTRY_DSN': 'undefined',
    __SENTRY_ENABLED__: 'false',
  })
})

test('vite.config.ts takes the define from the DSN switch', () => {
  const config = readFileSync('vite.config.ts', 'utf8')
  assert.match(config, /from '\.\/src\/config\/sentryBuildConfig\.ts'/)
  assert.match(config, /\.\.\.sentryDefine\(sentryBuildConfig\(target, env\)\)/)
  assert.doesNotMatch(config, /'import\.meta\.env\.VITE_SENTRY_DSN'/)
})

const production = { name: 'production' }

test('upload is on for production with a token: hidden maps, release, delete glob', () => {
  const upload = sentryUploadConfig(production, { SENTRY_AUTH_TOKEN: 't' }, '0.1.2')
  assert.equal(upload.sourcemap, 'hidden')
  assert.deepEqual(upload.plugin, {
    org: 'starlabrys',
    project: 'enx-chrome',
    authToken: 't',
    release: { name: `${TAG_PREFIX}0.1.2` },
    sourcemaps: { filesToDeleteAfterUpload: ['./dist-production/**/*.map'] },
  })
})

test('upload is off for other targets and for a missing or empty token', () => {
  const off = { plugin: undefined, sourcemap: false }
  for (const name of ['homelab', 'development']) {
    assert.deepEqual(
      sentryUploadConfig({ name }, { SENTRY_AUTH_TOKEN: 't' }, '1'),
      off
    )
  }
  assert.deepEqual(
    sentryUploadConfig(production, { SENTRY_AUTH_TOKEN: '' }, '1'),
    off
  )
  assert.deepEqual(sentryUploadConfig(production, {}, '1'), off)
})

test('vite.config.ts takes the plugin and build.sourcemap from sentryUploadConfig', () => {
  const config = readFileSync('vite.config.ts', 'utf8')
  assert.match(config, /sentryUploadConfig\(target, env, version\)/)
  assert.match(config, /sentryVitePlugin\(upload\.plugin\)/)
  assert.match(config, /sourcemap: upload\.sourcemap/)
})

test('build:e2e sets the target and the e2e switch explicitly', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.match(scripts['build:e2e'], /\bVITE_ENV=development\b/)
  assert.match(scripts['build:e2e'], /\bENX_E2E_BUILD=1\b/)
  for (const [name, script] of Object.entries(scripts)) {
    if (name !== 'build:e2e') assert.doesNotMatch(script, /ENX_E2E_BUILD/)
  }
})

function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

test('no module initialises Sentry globally or enables tracing', () => {
  const offenders = sources('src').filter(file =>
    /Sentry\.init\(|browserTracingIntegration|tracesSampleRate/.test(
      readFileSync(file, 'utf8')
    )
  )
  assert.deepEqual(offenders, [])
})
