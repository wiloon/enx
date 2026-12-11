import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertNoSourceMaps, stripSourceMaps } from '../package-prod.mjs'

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
