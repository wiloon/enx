// Which edition a deployment serves (ADR-035 Decisions 3 and 4, ADR-031).
//
// Pure and dependency-free on purpose: the standalone launcher
// (scripts/launch.mjs, run by plain Node before server.js) shares this rule
// with the app. Keep it to syntax Node can strip types from (no enums, no
// parameter properties) and import nothing.

export const EDITIONS = ['global', 'cn'] as const
export type Edition = (typeof EDITIONS)[number]

// `undefined` (variable unset) selects the global edition. Any set value must
// be exactly a supported name: an empty or padded string is a mistyped
// deployment, not "unset", so it fails loudly.
export function resolveEdition(value: string | undefined): Edition {
  if (value === undefined) return 'global'
  if ((EDITIONS as readonly string[]).includes(value)) return value as Edition
  throw new Error(
    `EDITION must be unset or exactly "global" or "cn"; got ${JSON.stringify(value)}`
  )
}

// Routes the China public review deployment does not serve (#1424): the app,
// sign-in and sign-up, invite and extension hand-off flows, the sample reader
// and the help guides. Each root also covers its descendants. The proxy
// redirects them to `/` before any auth widget or hand-off code can run.
const CN_DISABLED_ROOTS: readonly string[] = [
  '/app',
  '/account',
  '/admin',
  '/billing',
  '/invite',
  '/join',
  '/lookup',
  '/reader',
  '/reading-positions',
  '/pinned-sentences',
  '/rephrase',
  '/review',
  '/saved',
  '/settings',
  '/stats',
  '/words',
  '/welcome',
  '/sign-in',
  '/sign-up',
  '/extension/connected',
  '/help',
]

export function isCnDisabledPath(pathname: string): boolean {
  return CN_DISABLED_ROOTS.some(
    (root) => pathname === root || pathname.startsWith(`${root}/`)
  )
}
