// Production launcher (ADR-036 Decision 3): validates EDITION, AUTH_PROVIDER
// and the UI language settings (ADR-108), then loads the generated standalone
// server.js from the working directory.
//
// A bad EDITION, AUTH_PROVIDER, UI_LANGUAGES or UI_DEFAULT_LANGUAGE must stop
// the process at start-up with a readable message rather than surface as a 500
// on the first request. Node strips the types of the shared resolvers, so this
// and the server apply one rule. `next dev` and `next start` skip this check.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  resolveAuthProvider,
  resolveLogtoConfig,
} from '../src/lib/authProvider.ts'
import { resolveEdition } from '../src/lib/edition.ts'
import { resolveUiLanguageConfig } from '../src/lib/uiLanguage.ts'

try {
  const edition = resolveEdition(process.env.EDITION)
  const authProvider = resolveAuthProvider(process.env.AUTH_PROVIDER, edition)
  if (authProvider === 'logto') resolveLogtoConfig(process.env)
  resolveUiLanguageConfig({
    languages: process.env.UI_LANGUAGES,
    defaultLanguage: process.env.UI_DEFAULT_LANGUAGE,
    edition,
    authProvider,
  })
} catch (err) {
  console.error(`enx-ui: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

await import(pathToFileURL(path.resolve(process.cwd(), 'server.js')).href)
