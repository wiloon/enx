// Whether a build carries Sentry, and with which DSN (ADR-117 Decision 2).
// Pure, and imported by vite.config.ts and scripts/check-bundle-env.mjs, so the
// build and the bundle check cannot disagree.

import { resolveBuildTarget } from './targets.ts'

type Env = Record<string, string | undefined>

// The collector the e2e suite starts (enx-chrome/e2e), whatever DSN the
// developer's environment holds.
export const E2E_SENTRY_DSN = 'http://e2e@localhost:8766/1'

export interface SentryBuildConfig {
  dsn: string | undefined
  enabled: boolean
}

export function sentryBuildConfig(
  target: { name: string },
  env: Env
): SentryBuildConfig {
  const dsn =
    env.ENX_E2E_BUILD === '1'
      ? E2E_SENTRY_DSN
      : target.name === 'production'
        ? env.VITE_SENTRY_DSN
        : undefined
  return { dsn, enabled: typeof dsn === 'string' && dsn !== '' }
}

/**
 * What vite.config.ts puts into `define`. Vite inserts a string value as
 * source, so a DSN is JSON-quoted and "no DSN" is the code token `undefined`.
 */
export function sentryDefine(config: SentryBuildConfig): Record<string, string> {
  return {
    'import.meta.env.VITE_SENTRY_DSN':
      config.dsn === undefined ? 'undefined' : JSON.stringify(config.dsn),
    __SENTRY_ENABLED__: JSON.stringify(config.enabled),
  }
}

/** The same decision from a Vite mode and its loaded env. */
export function resolveSentryBuild(mode: string, env: Env): SentryBuildConfig {
  return sentryBuildConfig(resolveBuildTarget(mode, env), env)
}
