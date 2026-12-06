// Production launcher (ADR-036 Decision 3): validates EDITION and
// AUTH_PROVIDER, then loads the generated standalone server.js from the
// working directory.
//
// A bad EDITION or AUTH_PROVIDER must stop the process at start-up with a
// readable message rather than surface as a 500 on the first request. Node
// strips the types of the shared resolvers, so this and the app apply one
// rule.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveAuthProvider } from '../src/lib/authProvider.ts'
import { resolveEdition } from '../src/lib/edition.ts'

try {
  const edition = resolveEdition(process.env.EDITION)
  resolveAuthProvider(process.env.AUTH_PROVIDER, edition)
} catch (err) {
  console.error(`enx-ui: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

await import(pathToFileURL(path.resolve(process.cwd(), 'server.js')).href)
