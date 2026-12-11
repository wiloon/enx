// Jest stand-in for src/config/sentryBuild.ts (mapped in jest.config.js). A test
// turns reporting on by setting globalThis.__SENTRY_ENABLED__ = true (and
// process.env.VITE_SENTRY_DSN) before loading the module under test; unset
// means off, so suites that never opt in stay on the disabled path.
export const SENTRY_ENABLED: boolean =
  (globalThis as { __SENTRY_ENABLED__?: unknown }).__SENTRY_ENABLED__ === true
export const APP_VERSION: string = '1.2.3'

export const loadSentrySdk: (() => Promise<typeof import('@sentry/browser')>) | undefined =
  SENTRY_ENABLED ? () => import('@sentry/browser') : undefined
