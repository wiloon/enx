// Single source of truth for every deployment-specific URL in the extension.
//
// Build time only: vite.config.ts picks a target from the Vite mode / VITE_ENV
// (resolveBuildTarget), stamps it into the generated manifest (manifest.ts) and
// into the bundle (stampedEnv -> `define`). At run time src/config/env.ts reads
// the stamped values back and never indexes TARGETS, so a bundle carries only
// its own target. Runtime code must not import TARGETS.
//
// Keep this file free of `import.meta` / `process` so it stays loadable from
// the Vite config (Node) and from Jest (CommonJS) as well as the browser.

import {
  decodeAuthConfig,
  type ClerkAuthConfig,
  type AuthConfig,
  type AuthProviderId,
} from '../lib/auth/config.ts'

export type { AuthConfig, AuthProviderId }
export { clerkFrontendApiHost } from '../lib/auth/config.ts'

import { createPublicKey } from 'node:crypto'
import { resolveTargetName, type TargetName } from './targetNames.ts'

export { resolveTargetName, type TargetName } from './targetNames.ts'

type ChinaTargetName = 'production-cn' | 'homelab-cn'

export interface Target {
  name: TargetName
  manifestKey?: string
  apiBaseUrl: string
  frontendBaseUrl: string
  /**
   * Per-provider auth config (ADR-036). Selected at build time with the
   * target.
   */
  auth: AuthConfig
  /**
   * enx-ui origins that get the content script AND the externally_connectable
   * channel (ADR-019). Kept in one list so the two can't drift apart.
   */
  uiOrigins: string[]
  /**
   * RSSX Reader origins (ADR-033): they get the content script and the RSSX
   * site adapter, but no host permission or external messaging. The reader
   * lives on a LAN host, so only the homelab and dev builds list it; the store
   * build stays off private domains.
   */
  rssxOrigins: string[]
  /**
   * Generic sites that get the content script (and a host permission) in this
   * build only. They stay ordinary sites: no Reader or RSSX adapter, no
   * enx-ui stamps. Empty in every declared target; the E2E build fills it
   * through VITE_CONTENT_SCRIPT_ORIGINS (ADR-119).
   */
  contentScriptOrigins: string[]
}

const RSSX_LAB_ORIGIN = 'https://rssx-lab.wiloon.com'

// Clerk *development* instance (rational-deer-4450). A production build should
// override it with VITE_CLERK_PUBLISHABLE_KEY once a prod instance exists.
export const DEV_CLERK_PUBLISHABLE_KEY =
  'pk_test_cmF0aW9uYWwtZGVlci00NDUwLmNsZXJrLmFjY291bnRzLmRldiQ'

const LOCAL_UI_ORIGIN = 'http://localhost:3000'

const clerkAuth = (
  publishableKey: string,
  syncHost: string
): ClerkAuthConfig => ({
  provider: 'clerk',
  publishableKey,
  syncHost,
})

export const TARGETS = {
  development: {
    name: 'development',
    // enx-api's dev server (`port` in enx-api/config.toml).
    apiBaseUrl: 'http://localhost:8091',
    frontendBaseUrl: LOCAL_UI_ORIGIN,
    auth: clerkAuth(DEV_CLERK_PUBLISHABLE_KEY, LOCAL_UI_ORIGIN),
    uiOrigins: [LOCAL_UI_ORIGIN],
    rssxOrigins: [RSSX_LAB_ORIGIN],
    contentScriptOrigins: [],
  },
  homelab: {
    name: 'homelab',
    apiBaseUrl: 'https://enx-api.wiloon.lab',
    frontendBaseUrl: 'https://enx.wiloon.lab',
    auth: clerkAuth(DEV_CLERK_PUBLISHABLE_KEY, 'https://enx.wiloon.lab'),
    // The homelab build doubles as the day-to-day dev build, so it keeps the
    // localhost origin; the production build deliberately does not.
    uiOrigins: [LOCAL_UI_ORIGIN, 'https://enx.wiloon.lab'],
    rssxOrigins: [RSSX_LAB_ORIGIN],
    contentScriptOrigins: [],
  },
  // The second HomeLab copy for automated tests (w10n-config ADR-0007): the
  // fake AI, its own database, and the only one with Stripe webhooks.
  // `homelab` stays the copy on the real AI for manual checks.
  'homelab-test': {
    name: 'homelab-test',
    apiBaseUrl: 'https://enx-api-test.wiloon.lab',
    frontendBaseUrl: 'https://enx-test.wiloon.lab',
    auth: clerkAuth(DEV_CLERK_PUBLISHABLE_KEY, 'https://enx-test.wiloon.lab'),
    uiOrigins: [LOCAL_UI_ORIGIN, 'https://enx-test.wiloon.lab'],
    rssxOrigins: [RSSX_LAB_ORIGIN],
    contentScriptOrigins: [],
  },
  production: {
    name: 'production',
    // Catglish production (ADR-031): catglish.com serves enx-ui, api.catglish.com
    // serves enx-api. The Clerk publishable key comes from .env.production
    // (VITE_CLERK_PUBLISHABLE_KEY, a pk_live_ key for clerk.catglish.com); the
    // dev key below is only a fallback so a bare `--mode production` build still
    // boots -- it must never ship, which .env.production prevents.
    apiBaseUrl: 'https://api.catglish.com',
    frontendBaseUrl: 'https://catglish.com',
    // Not the website: a production Clerk instance sets the `__client` cookie
    // on its Frontend API host (Domain=clerk.catglish.com), and
    // @clerk/chrome-extension reads that cookie at syncHost. With
    // https://catglish.com here the extension never sees the session.
    auth: clerkAuth(DEV_CLERK_PUBLISHABLE_KEY, 'https://clerk.catglish.com'),
    uiOrigins: ['https://catglish.com'],
    rssxOrigins: [],
    contentScriptOrigins: [],
  },
  test: {
    name: 'test',
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: LOCAL_UI_ORIGIN,
    auth: clerkAuth(DEV_CLERK_PUBLISHABLE_KEY, LOCAL_UI_ORIGIN),
    uiOrigins: [LOCAL_UI_ORIGIN],
    rssxOrigins: [],
    contentScriptOrigins: [],
  },
} satisfies Record<Exclude<TargetName, ChinaTargetName>, Target>

export const DEFAULT_TARGET = 'homelab'

/**
 * Override URLs and auth settings without changing the target's provider.
 */
export function applyOverrides(
  target: Target,
  env: Record<string, string | undefined>
): Target {
  const defaults = stampedEnv(target)
  return {
    ...target,
    apiBaseUrl: env.VITE_API_BASE_URL || target.apiBaseUrl,
    frontendBaseUrl: env.VITE_FRONTEND_BASE_URL || target.frontendBaseUrl,
    auth: decodeAuthConfig(key =>
      key === 'VITE_AUTH_PROVIDER'
        ? target.auth.provider
        : (env[key] ?? defaults[key])
    ),
    uiOrigins: originList(env.VITE_ENX_UI_ORIGINS) ?? target.uiOrigins,
    contentScriptOrigins:
      originList(env.VITE_CONTENT_SCRIPT_ORIGINS) ??
      target.contentScriptOrigins,
  }
}

// A comma-separated override, or undefined when unset or empty.
function originList(value: string | undefined): string[] | undefined {
  return value
    ? value
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean)
    : undefined
}

function resolveChinaTarget(
  name: ChinaTargetName,
  env: Record<string, string | undefined>
): Target {
  const required = (key: string) => {
    const value = env[key]?.trim()
    if (!value) throw new Error(`Missing ${key}`)
    return value
  }
  const url = (key: string, originOnly = false) => {
    const value = required(key)
    try {
      const parsed = new URL(value)
      if (
        /^https?:\/\//i.test(value) &&
        !parsed.username &&
        !parsed.password &&
        !parsed.search &&
        !parsed.hash &&
        !/[?#]/.test(value) &&
        (!originOnly || /^https?:\/\/[^/?#\\]+\/?$/i.test(value))
      ) {
        if (originOnly) return parsed.origin
        if (key === 'VITE_CN_API_BASE_URL') {
          return parsed.origin + parsed.pathname.replace(/\/+$/, '')
        }
        return value
      }
    } catch {
      // Report the input key below.
    }
    throw new Error(`Invalid ${key}`)
  }
  const frontendBaseUrl = url('VITE_CN_FRONTEND_BASE_URL', true)
  const manifestKey = required('VITE_CN_MANIFEST_KEY')
  try {
    const bytes = Buffer.from(manifestKey, 'base64')
    const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' })
    if (
      key.export({ format: 'der', type: 'spki' }).toString('base64') !== manifestKey
    ) {
      throw new Error('Noncanonical public key')
    }
  } catch {
    throw new Error('Invalid VITE_CN_MANIFEST_KEY')
  }
  return {
    name,
    manifestKey,
    apiBaseUrl: url('VITE_CN_API_BASE_URL'),
    frontendBaseUrl,
    auth: {
      provider: 'logto',
      endpoint: url('VITE_CN_LOGTO_ENDPOINT'),
      appId: required('VITE_CN_LOGTO_APP_ID'),
      resource: url('VITE_CN_LOGTO_RESOURCE'),
    },
    uiOrigins: [frontendBaseUrl],
    rssxOrigins: [],
    contentScriptOrigins: [],
  }
}

/**
 * CN modes require matching VITE_ENV and CN-specific configuration. Global
 * targets resolve VITE_ENV first, then mode, then homelab, with overrides.
 */
export function resolveBuildTarget(
  mode: string,
  env: Record<string, string | undefined>
): Target {
  if (mode === 'production-cn' || mode === 'homelab-cn') {
    if (env.VITE_ENV !== undefined && resolveTargetName(env.VITE_ENV) !== mode) {
      throw new Error(`VITE_ENV must match CN mode ${mode}`)
    }
    return resolveChinaTarget(mode, env)
  }
  // Build-only fixture for the Logto provider.
  if (mode === 'logto-fixture') {
    return applyOverrides(
      {
        ...TARGETS.test,
        auth: {
          provider: 'logto',
          endpoint: 'https://logto.example.com',
          appId: 'fixture-app',
          resource: 'https://api.example.com',
        },
      },
      env
    )
  }
  const name =
    resolveTargetName(env.VITE_ENV) ?? resolveTargetName(mode) ?? DEFAULT_TARGET
  if (name === 'production-cn' || name === 'homelab-cn') {
    throw new Error('VITE_ENV requires the matching CN build mode')
  }
  return applyOverrides(TARGETS[name], env)
}

/**
 * The build env keys a target is stamped into (vite.config.ts `define`), which
 * src/config/env.ts reads back at run time.
 */
export function stampedEnv(target: Target): Record<string, string> {
  return {
    VITE_ENV: target.name,
    VITE_API_BASE_URL: target.apiBaseUrl,
    VITE_FRONTEND_BASE_URL: target.frontendBaseUrl,
    VITE_AUTH_PROVIDER: target.auth.provider,
    ...(target.auth.provider === 'clerk'
      ? {
          VITE_CLERK_PUBLISHABLE_KEY: target.auth.publishableKey,
          VITE_CLERK_SYNC_HOST: target.auth.syncHost,
        }
      : {
          VITE_LOGTO_ENDPOINT: target.auth.endpoint,
          VITE_LOGTO_APP_ID: target.auth.appId,
          VITE_LOGTO_RESOURCE: target.auth.resource,
        }),
    VITE_ENX_UI_ORIGINS: target.uiOrigins.join(','),
    VITE_RSSX_ORIGINS: target.rssxOrigins.join(','),
  }
}
