import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extensionId } from '../../src/config/manifest.ts'
import * as packaging from '../package-prod.mjs'

const { assertNoSourceMaps, stripSourceMaps } = packaging
const { key } = JSON.parse(
  readFileSync(new URL('../../manifest.json', import.meta.url))
)

function stage(manifest, files) {
  const dir = mkdtempSync(join(tmpdir(), 'package-prod-'))
  mkdirSync(join(dir, 'assets'))
  for (const file of files) writeFileSync(join(dir, file), '{}')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}

const withMaps = () => ({
  name: 'x',
  web_accessible_resources: [
    { resources: ['assets/a.js', 'assets/a.js.map'], matches: ['<all_urls>'] },
    { resources: ['assets/b.js.map'], matches: ['<all_urls>'] },
  ],
})

test('stripSourceMaps removes map files and map resources, keeps the rest', () => {
  const dir = stage(withMaps(), [
    'assets/a.js',
    'assets/a.js.map',
    'assets/b.js.map',
  ])
  stripSourceMaps(dir)
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.web_accessible_resources, [
    { resources: ['assets/a.js'], matches: ['<all_urls>'] },
  ])
  assert.doesNotThrow(() => assertNoSourceMaps(dir))
  assert.equal(readFileSync(join(dir, 'assets/a.js'), 'utf8'), '{}')
})

test('assertNoSourceMaps refuses a leftover map file', () => {
  const dir = stage({ name: 'x' }, ['assets/a.js.map'])
  assert.throws(() => assertNoSourceMaps(dir), /a\.js\.map/)
})

test('assertNoSourceMaps refuses a manifest that still names a map', () => {
  const dir = stage(withMaps(), ['assets/a.js'])
  assert.throws(() => assertNoSourceMaps(dir), /a\.js\.map/)
})

test('assertNoSourceMaps passes on a clean tree', () => {
  const dir = stage(
    { name: 'x', web_accessible_resources: [{ resources: ['a.js'] }] },
    ['assets/a.js']
  )
  assert.doesNotThrow(() => assertNoSourceMaps(dir))
})

function productionFixture(t, manifestKey) {
  const staged = stage({ ...withMaps(), version: '1.2.3', key: manifestKey }, [
    'assets/a.js',
    'assets/a.js.map',
    'assets/b.js.map',
  ])
  t.after(() => rmSync(staged, { recursive: true, force: true }))
  const out = mkdtempSync(join(tmpdir(), 'production-zips-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  return { staged, out }
}

test('the production writer makes an unpacked ZIP and a keyless Store ZIP', t => {
  const { staged, out } = productionFixture(t, key)
  packaging.writeProductionArchives(staged, out, '1.2.3')

  for (const suffix of ['', '-webstore']) {
    const zip = join(out, `catglish-1.2.3${suffix}.zip`)
    const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' })
    const manifest = JSON.parse(unzip('-p', zip, 'manifest.json'))
    if (suffix) {
      assert.equal(Object.hasOwn(manifest, 'key'), false)
    } else {
      assert.equal(
        extensionId(manifest.key),
        'combdcldlodkikjfhjbdbogjlfmnbjkf'
      )
      assert.equal(manifest.key, key)
    }
    const { key: _key, ...contents } = manifest
    assert.deepEqual(contents, {
      name: 'x',
      version: '1.2.3',
      web_accessible_resources: [
        { resources: ['assets/a.js'], matches: ['<all_urls>'] },
      ],
    })
    assert.doesNotMatch(unzip('-Z1', zip), /\.map$/m)
    assert.equal(unzip('-p', zip, 'assets/a.js'), '{}')
  }
})

for (const [kind, invalidKey] of [
  ['missing', undefined],
  ['mismatched', 'YWJj'],
]) {
  test(`the production writer rejects a ${kind} key before writing either ZIP`, t => {
    const { staged, out } = productionFixture(t, invalidKey)
    assert.throws(
      () => packaging.writeProductionArchives(staged, out, '1.2.3'),
      /manifest key.*combdcldlodkikjfhjbdbogjlfmnbjkf/
    )
    assert.deepEqual(readdirSync(out), [])
  })
}

for (const [reason, release, error] of [
  ['HEAD has no exact release tag', null, /HEAD is not on a chrome-v/],
  [
    'build and release versions differ',
    '1.2.4',
    /version 1\.2\.3.*chrome-v1\.2\.4/,
  ],
]) {
  test(`the production writer rejects packaging when ${reason}`, t => {
    const { staged, out } = productionFixture(t, key)
    assert.throws(
      () => packaging.writeProductionArchives(staged, out, release),
      error
    )
    assert.deepEqual(readdirSync(out), [])
  })
}
