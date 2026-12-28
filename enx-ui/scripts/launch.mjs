// The production launcher validates edition, auth and UI language settings
// before loading the generated standalone server.js from the working directory.
//
// Node strips the types of the shared resolvers so configuration errors can
// stop the process at start-up. `next dev` and `next start` skip this check.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  resolveAuthProvider,
  resolveLogtoConfig,
  resolveLogtoWeChatIdpName,
} from '../src/lib/authProvider.ts'
import { resolveEdition } from '../src/lib/edition.ts'
import { resolveUiLanguageConfig } from '../src/lib/uiLanguage.ts'

try {
  const edition = resolveEdition(process.env.EDITION)
  const authProvider = resolveAuthProvider(process.env.AUTH_PROVIDER, edition)
  if (authProvider === 'logto') resolveLogtoConfig(process.env)
  resolveLogtoWeChatIdpName(process.env, edition, authProvider)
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
