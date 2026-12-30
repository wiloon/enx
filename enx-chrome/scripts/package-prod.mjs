#!/usr/bin/env node
/**
 * Package the tagged production build for both Load unpacked and manual Store
 * upload (ADR-031 §6b). Run via pnpm package:prod or task package-prod.
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  cpSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionId } from '../src/config/manifest.ts'
import { releaseVersion } from './version.mjs'

const STORE_ID = 'combdcldlodkikjfhjbdbogjlfmnbjkf'
const isMap = name => name.endsWith('.map')

function mapFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter(isMap)
    .map(file => join(dir, file))
}

/**
 * Source maps go to Sentry, never to the store (ADR-117 Decision 1).
 * crxjs lists every emitted .map in web_accessible_resources and the upload
 * plugin leaves the manifest alone, so remove the files and their entries from
 * the staged tree; a group left with no resources is dropped.
 */
export function stripSourceMaps(stage) {
  for (const file of mapFiles(stage)) rmSync(file)
  const path = join(stage, 'manifest.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (Array.isArray(manifest.web_accessible_resources)) {
    manifest.web_accessible_resources = manifest.web_accessible_resources
      .map(group => ({
        ...group,
        resources: (group.resources ?? []).filter(name => !isMap(name)),
      }))
      .filter(group => group.resources.length > 0)
  }
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

/** Throws when the staged tree still has a .map file or names one. */
export function assertNoSourceMaps(stage) {
  const found = mapFiles(stage).map(file => relative(stage, file))
  const manifest = JSON.parse(
    readFileSync(join(stage, 'manifest.json'), 'utf8')
  )
  for (const group of manifest.web_accessible_resources ?? []) {
    found.push(...(group.resources ?? []).filter(isMap))
  }
  if (found.length > 0) {
    throw new Error(`Source maps must not ship: ${found.join(', ')}`)
  }
}

/** Write both archives from disposable staging, leaving its manifest keyless. */
export function writeProductionArchives(stageDir, outDir, release) {
  const manifestPath = join(stageDir, 'manifest.json')
  const staged = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!release) {
    throw new Error(
      'HEAD is not on a chrome-v* tag; only releases are packaged.'
    )
  }
  if (staged.version !== release) {
    throw new Error(
      `dist-production/ is version ${staged.version}, but HEAD is tagged ` +
        `chrome-v${release}. Rebuild with \`pnpm build:prod\`.`
    )
  }

  if (typeof staged.key !== 'string' || extensionId(staged.key) !== STORE_ID) {
    throw new Error(`Production manifest key must resolve to ${STORE_ID}.`)
  }

  const manifest = stripSourceMaps(stageDir)
  assertNoSourceMaps(stageDir)

  const zip = suffix => {
    const name = `catglish-${release}${suffix}.zip`
    // -X excludes macOS extended attributes that the Store rejects.
    execFileSync('zip', ['-r', '-q', '-X', resolve(outDir, name), '.'], {
      cwd: stageDir,
    })
    return name
  }

  const download = zip('')
  delete manifest.key
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return [download, zip('-webstore')]
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const dist = join(root, 'dist-production')
  const outDir = join(root, 'dist-webstore')
  const stageDir = join(outDir, 'package')

  if (!existsSync(dist)) {
    console.error('dist-production/ not found. Run `pnpm build:prod` first.')
    process.exit(1)
  }

  const manifestPath = join(dist, 'manifest.json')
  if (!existsSync(manifestPath)) {
    console.error(`No manifest.json in dist-production/. Did the build finish?`)
    process.exit(1)
  }

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  cpSync(dist, stageDir, { recursive: true })
  const archives = writeProductionArchives(stageDir, outDir, releaseVersion())
  rmSync(stageDir, { recursive: true, force: true })
  for (const zipName of archives)
    console.log(`Wrote ${join('dist-webstore', zipName)}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
