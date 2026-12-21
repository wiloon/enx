import { readdirSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { resolveSentryBuild } from '../src/config/sentryBuildConfig.ts'

// A build with no stamped DSN must not carry the SDK (ADR-117 Decision 2).
const SENTRY_SDK = /sentry\.javascript|@sentry\//

export function checkBundleEnv(root, { sentryEnabled = true } = {}) {
  let javascriptFiles = 0
  const offenders = []
  function scan(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name)
      if (entry.isDirectory()) {
        scan(file)
      } else {
        const source = readFileSync(file, 'utf8')
        if (file.endsWith('.js')) javascriptFiles++
        if (!sentryEnabled && SENTRY_SDK.test(source)) {
          offenders.push(`${file}: Sentry SDK code in a build with no DSN`)
        }
        const pattern =
          /(?:\b(VITE_[A-Za-z0-9_]+)|"(VITE_[A-Za-z0-9_]+)"|'(VITE_[A-Za-z0-9_]+)')\s*:/g
        for (const match of source.matchAll(pattern)) {
          offenders.push(
            `${file}: forbidden env object key ${match[1] ?? match[2] ?? match[3]}`
          )
        }
      }
    }
  }
  scan(root)
  if (offenders.length) {
    throw new Error(offenders.join('\n'))
  }
  if (!javascriptFiles)
    throw new Error(`${root}: no JavaScript bundles (.js) found`)
  return javascriptFiles
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? 'dist-production')
  const mode = process.argv[3] ?? 'production'
  try {
    // The same decision vite.config.ts made for `vite build --mode <mode>`.
    const { enabled } = resolveSentryBuild(
      mode,
      loadEnv(mode, process.cwd(), '')
    )
    const count = checkBundleEnv(root, { sentryEnabled: enabled })
    console.log(`Checked ${count} JavaScript bundles in ${root}`)
  } catch (error) {
    console.error(`Bundle env check failed: ${error.message}`)
    process.exitCode = 1
  }
}
