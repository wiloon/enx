import { defineConfig } from '@playwright/test'
import { SITE } from './src/lib/site'
import { initAuthRunId, loginAvailable } from './e2e/auth-state'
import {
  CN_ORIGIN,
  SENTRY_ORIGIN,
  ZH_ORIGIN,
  e2eProjects,
} from './e2e/e2e-projects'
import { clerkPublishableKey } from './e2e/clerk-publishable-key'
import { scaled } from './e2e/timeout-scale'

// Before Playwright forks workers, so auth-setup and every signed-in worker
// share one snapshot path (ADR-120).
initAuthRunId()

// Test-owned API stub for /pricing's server fetch (issue #1082). Fixed port
// so Next can take the origin as API_BASE_URL when both webServers start.
const E2E_API_STUB_ORIGIN = 'http://127.0.0.1:18091'
// The China edition server (#1424) and the request recorder its API_BASE_URL
// points at: the shell must render without enx-api, so the recorder must see
// nothing.
const E2E_REQUEST_SENTINEL_ORIGIN = 'http://127.0.0.1:18092'
// The fake Sentry ingest the :3003 server's SENTRY_DSN points at (#1651).
const E2E_SENTRY_INGEST_ORIGIN = 'http://127.0.0.1:18093'

// The Next servers on :3000 and :3003 share these (see the servers below for
// what differs).
const NEXT_ENV = {
  API_BASE_URL: E2E_API_STUB_ORIGIN,
  ENX_EXTENSION_ID: SITE.chromeExtensionId,
  ENX_EXTENSION_WEB_STORE_URL: SITE.chromeWebStoreUrl,
  CLERK_PUBLISHABLE_KEY: clerkPublishableKey(),
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: '/sign-in',
  NEXT_PUBLIC_CLERK_SIGN_UP_URL: '/sign-up',
  NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL: '/app',
  NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL: '/app',
  CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY || 'sk_test_placeholder',
}

export default defineConfig({
  testDir: './e2e',
  // Load-aware (#1578): one scale, E2E_TIMEOUT_SCALE, for every timeout.
  timeout: scaled(30_000),
  expect: { timeout: scaled(5_000) },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['html'], ['./e2e/metrics-reporter.ts']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  // Mobile width is paused (#1913): @mobile tests run only with E2E_MOBILE=1.
  projects: e2eProjects({
    loginAvailable,
    includeMobile: process.env.E2E_MOBILE === '1',
  }),
  webServer: [
    {
      command: 'node ./e2e/request-sentinel.mjs',
      url: `${E2E_REQUEST_SENTINEL_ORIGIN}/__sentinel/requests`,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
    },
    {
      command: 'node ./e2e/sentry-ingest.mjs',
      url: `${E2E_SENTRY_INGEST_ORIGIN}/__ingest/events`,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
    },
    {
      command: 'node ./e2e/free-daily-lookup-limit-stub.mjs',
      url: `${E2E_API_STUB_ORIGIN}/api/dictionary/free-daily-lookup-limit`,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
    },
    {
      // Same as `pnpm dev`, but without pnpm in between: pnpm 12's native
      // binary starts the script in a new process group, so Playwright's
      // teardown (SIGKILL to the webServer's group) misses next dev, which then
      // holds the output pipe open until the teardown timeout and lingers on
      // :3000 to block the next run.
      command: './node_modules/.bin/next dev --turbopack',
      url: 'http://localhost:3000',
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
      // Server components (e.g. /pricing) fetch enx-api directly; the stub
      // answers the free-limit endpoint. Force the stub origin so a developer
      // API_BASE_URL from .env.local cannot bypass it. Browser-side specs
      // still stub /api/** with page.route(). Clerk's dev publishable key
      // (ADR-015) is non-secret.
      env: {
        ...NEXT_ENV,
        ENX_READING_POSITIONS_ENABLED: 'true',
        ENX_PINNED_SENTENCES_ENABLED: 'true',
        ENX_REVIEW_ENABLED: 'true',
      },
    },
    {
      // The runtime default language (ADR-106): the same app with
      // UI_DEFAULT_LANGUAGE=zh, in its own build directory.
      command: './node_modules/.bin/next dev --turbopack --port 3001',
      url: ZH_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
      env: {
        ...NEXT_ENV,
        UI_DEFAULT_LANGUAGE: 'zh',
        // Selectable theme coverage uses both root layouts on this server.
        ENX_THEME_SWITCH_ENABLED: 'true',
        ENX_READING_POSITIONS_ENABLED: 'false',
        ENX_PINNED_SENTENCES_ENABLED: 'false',
        NEXT_DIST_DIR: '.next-zh',
      },
    },
    {
      // EDITION=cn with no Clerk credentials at all, in its own build
      // directory. API_BASE_URL points at the request recorder, a test-only
      // override: production leaves it unset.
      command: './node_modules/.bin/next dev --turbopack --port 3002',
      url: CN_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
      env: {
        API_BASE_URL: E2E_REQUEST_SENTINEL_ORIGIN,
        ENX_EXTENSION_ID: SITE.chromeExtensionId,
        ENX_EXTENSION_WEB_STORE_URL: SITE.chromeWebStoreUrl,
        CLERK_PUBLISHABLE_KEY: '',
        CLERK_SECRET_KEY: '',
        EDITION: 'cn',
        AUTH_PROVIDER: 'none',
        UI_DEFAULT_LANGUAGE: 'zh',
        SITE_URL: CN_ORIGIN,
        NEXT_DIST_DIR: '.next-cn',
      },
    },
    {
      // Error reporting on (#1651): the :3000 app with SENTRY_DSN pointing at
      // the fake ingest. Only sentry.spec.ts talks to it; the other servers
      // leave SENTRY_DSN and ENX_VERSION unset.
      command: './node_modules/.bin/next dev --turbopack --port 3003',
      url: SENTRY_ORIGIN,
      reuseExistingServer: !process.env.CI,
      timeout: scaled(60_000),
      env: {
        ...NEXT_ENV,
        SENTRY_DSN: `http://key@${new URL(E2E_SENTRY_INGEST_ORIGIN).host}/1`,
        ENX_VERSION: 'e2e-sentry',
        NEXT_DIST_DIR: '.next-sentry',
      },
    },
  ],
})
