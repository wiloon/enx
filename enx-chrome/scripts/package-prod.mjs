#!/usr/bin/env node
/**
 * Build the production package, the zip that is uploaded to the Chrome Web
 * Store.
 *
 *   pnpm package:prod    # or: task package-prod
 *
 * .github/workflows/enx-chrome-release.yml runs this for every chrome-v* tag
 * (`task release`) and attaches the zip to a GitHub Release.
 *
 * Writes dist-webstore/catglish-<version>.zip.
 *
 * It only packages a release: HEAD must sit exactly on a chrome-v* tag and
 * the build in dist-production/ must carry that tag's version (ADR-031 §6a).
 * A build between tags gets a four-segment dev version such as 0.1.2.5,
 * which must never reach the store -- a later real 0.1.3 would still upload,
 * but the store would have shipped an untagged build in between.
 *
 * The other thing this does that a plain `zip -r` does not: it STRIPS the
 * top-level "key" field from the manifest.
 *
 * Why that matters. enx-chrome/manifest.json ships a fixed `key` so that an
 * unpacked local load always gets the same extension id
 * (combdcldlodkikjfhjbdbogjlfmnbjkf) -- a whole chain of config depends on
 * that id being stable: Clerk's authorized_parties, enx-ui's
 * NEXT_PUBLIC_ENX_EXTENSION_ID, the ADR-019 web-to-extension channel.
 *
 * But the Chrome Web Store REJECTS a first upload ("Add new item") whose
 * manifest contains a `key`: "key field not allowed in manifest". The store
 * mints its own key pair and derives the public id from it.
 *
 * So the flow is:
 *   1. upload this zip (no key) as a new item  -> store assigns the real id
 *   2. Package tab -> "View public key" -> copy it
 *   3. paste it into manifest.json as `key` (replacing the dev one)
 *   4. every later "Upload new package" may keep the key
 *
 * After step 3 the local unpacked id and the Web Store id are the same, which
 * is what you want -- but it also means the dev id changes, so re-check every
 * place that hardcodes it (see LAUNCH-CHECKLIST §6.1).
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
import { releaseVersion } from './version.mjs'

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
  stripSourceMaps(stageDir)

  const manifest = JSON.parse(
    readFileSync(join(stageDir, 'manifest.json'), 'utf8')
  )
  const release = releaseVersion()
  if (!release) {
    console.error('HEAD is not on a chrome-v* tag; only releases are packaged.')
    console.error('Tag the release first, e.g. git tag chrome-v0.1.2')
    process.exit(1)
  }
  if (manifest.version !== release) {
    console.error(
      `dist-production/ is version ${manifest.version}, but HEAD is tagged ` +
        `chrome-v${release}. Rebuild with \`pnpm build:prod\`.`
    )
    process.exit(1)
  }

  const hadKey = Object.prototype.hasOwnProperty.call(manifest, 'key')
  delete manifest.key
  writeFileSync(
    join(stageDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  )

  try {
    assertNoSourceMaps(stageDir)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }

  const zipName = `catglish-${manifest.version}.zip`
  // -r recurse, -q quiet, -X drop macOS extended attributes (the store rejects
  // packages containing __MACOSX/ and friends).
  execFileSync('zip', ['-r', '-q', '-X', join('..', zipName), '.'], {
    cwd: stageDir,
  })
  rmSync(stageDir, { recursive: true, force: true })

  console.log(`Wrote ${join('dist-webstore', zipName)}`)
  console.log(`  name:    ${manifest.name}`)
  console.log(`  version: ${manifest.version}`)
  console.log(
    `  key:     ${hadKey ? 'stripped (required for the FIRST upload)' : 'was not present'}`
  )

  const broad = (manifest.host_permissions ?? []).filter(
    p => p === 'http://*/*' || p === 'https://*/*'
  )
  if (broad.length > 0) {
    console.log('')
    console.log(
      `  NOTE: host_permissions requests all-URLs (${broad.join(', ')}).`
    )
    console.log(
      '  That is fine for getting an id from a draft, but when you actually'
    )
    console.log(
      '  submit for review it triggers the broad-permissions justification'
    )
    console.log('  path and noticeably slows approval.')
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
