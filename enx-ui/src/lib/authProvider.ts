// Which auth provider a deployment runs (ADR-036 Decision 3, ADR-031).
//
// Pure and dependency-free on purpose: the server adapter (src/auth/) and the
// standalone launcher (scripts/launch.mjs, run by plain Node before
// server.js) share this one rule. Keep it to syntax Node can strip types
// from (no enums, no parameter properties) and import nothing.

export const AUTH_PROVIDERS = ['clerk', 'logto', 'none'] as const
export type AuthProviderName = (typeof AUTH_PROVIDERS)[number]

// `undefined` (variable unset) selects Clerk. Any set value must be exactly a
// supported name: an empty or padded string is a mistyped deployment, not
// "unset", so it fails loudly instead of silently picking Clerk.
//
// `none` is the China public review phase (ADR-113): a public shell with no
// identity provider, valid only with EDITION=cn. `edition` is the raw EDITION
// value; the caller validates it with resolveEdition.
export function resolveAuthProvider(
  value: string | undefined,
  edition?: string
): AuthProviderName {
  if (value === undefined) return 'clerk'
  if (value === 'none' && edition !== 'cn') {
    throw new Error(
      `AUTH_PROVIDER "none" is only allowed with EDITION=cn; got EDITION=${JSON.stringify(edition ?? 'global')}`
    )
  }
  if ((AUTH_PROVIDERS as readonly string[]).includes(value)) {
    return value as AuthProviderName
  }
  throw new Error(
    `AUTH_PROVIDER must be unset or exactly "clerk" or "logto" (or "none" with EDITION=cn); got ${JSON.stringify(value)}`
  )
}

// Shared by the standalone launcher and the server-side Logto route handlers.
// Never include this configuration in RuntimeEnv (which is sent to browsers).
export function resolveLogtoConfig(env: Record<string, string | undefined>) {
  const required = (name: string) => {
    const value = env[name]
    if (!value || value.trim() !== value) throw new Error(`${name} is required`)
    return value
  }
  const url = (name: string, originOnly = false) => {
    const value = required(name)
    const parsed = URL.canParse(value) ? new URL(value) : null
    if (
      !parsed ||
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.hash ||
      parsed.search ||
      (originOnly && parsed.pathname !== '/')
    ) {
      throw new Error(`${name} must be a valid HTTP(S) URL`)
    }
    return originOnly ? parsed.origin : value
  }
  const baseUrl = url('LOGTO_BASE_URL', true)
  const cookieSecret = required('LOGTO_COOKIE_SECRET')
  if (cookieSecret.length < 32)
    throw new Error('LOGTO_COOKIE_SECRET must be at least 32 characters')
  return {
    endpoint: url('LOGTO_ENDPOINT', true),
    appId: required('LOGTO_APP_ID'),
    appSecret: required('LOGTO_APP_SECRET'),
    cookieSecret,
    resources: [url('LOGTO_API_RESOURCE')],
    scopes: ['profile', 'email'],
    baseUrl,
    cookieSecure: baseUrl.startsWith('https:'),
  }
}
