// Auth config shape shared by targets.ts (Vite/Node) and the runtime adapter.
// Keep this file free of React, path aliases, and other runtime imports so
// vite.config.ts can load it through targets.ts.

export type AuthProviderId = 'clerk' | 'logto'

export interface ClerkAuthConfig {
  provider: 'clerk'
  /** Clerk publishable key (not secret). */
  publishableKey: string
  /**
   * Origin whose session cookie the extension mirrors. Not where the sign-in
   * tab goes — that is frontendBaseUrl (ADR-020).
   */
  syncHost: string
}

export interface LogtoAuthConfig {
  provider: 'logto'
  endpoint: string
  appId: string
  resource: string
}

export type AuthConfig = ClerkAuthConfig | LogtoAuthConfig

// Clerk encodes its Frontend API hostname in the public key.
export function clerkFrontendApiHost(publishableKey: string): string | null {
  if (!/^pk_(test|live)_/.test(publishableKey)) return null
  try {
    const decoded = atob(publishableKey.replace(/^pk_(test|live)_/, ''))
    return /^[a-z0-9.-]+\$$/i.test(decoded) ? decoded.slice(0, -1) : null
  } catch {
    return null
  }
}

type AuthEnvKey =
  | 'VITE_AUTH_PROVIDER'
  | 'VITE_CLERK_PUBLISHABLE_KEY'
  | 'VITE_CLERK_SYNC_HOST'
  | 'VITE_LOGTO_ENDPOINT'
  | 'VITE_LOGTO_APP_ID'
  | 'VITE_LOGTO_RESOURCE'

export function decodeAuthConfig(
  read: (key: AuthEnvKey) => string | undefined
): AuthConfig {
  const required = (key: AuthEnvKey) => {
    const value = read(key)
    if (!value?.trim()) throw new Error(`[ENX Config] Missing ${key}`)
    return value
  }
  const url = (key: AuthEnvKey) => {
    const value = required(key)
    try {
      const parsed = new URL(value)
      if (
        ['http:', 'https:'].includes(parsed.protocol) &&
        !parsed.username &&
        !parsed.password
      )
        return value
    } catch {
      // Report the config key instead of the URL.
    }
    throw new Error(`[ENX Config] Invalid ${key}`)
  }
  const provider = required('VITE_AUTH_PROVIDER')
  if (provider === 'clerk') {
    const publishableKey = required('VITE_CLERK_PUBLISHABLE_KEY')
    if (!clerkFrontendApiHost(publishableKey))
      throw new Error('[ENX Config] Invalid VITE_CLERK_PUBLISHABLE_KEY')
    return { provider, publishableKey, syncHost: url('VITE_CLERK_SYNC_HOST') }
  }
  if (provider === 'logto') {
    return {
      provider,
      endpoint: url('VITE_LOGTO_ENDPOINT'),
      appId: required('VITE_LOGTO_APP_ID'),
      resource: url('VITE_LOGTO_RESOURCE'),
    }
  }
  throw new Error(`[ENX Config] Unsupported auth provider: ${provider}`)
}
