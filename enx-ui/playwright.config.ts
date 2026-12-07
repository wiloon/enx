import { defineConfig, devices } from '@playwright/test'
import { SITE } from './src/lib/site'
import {
  AUTH_SETUP_PROJECT,
  SIGNED_IN_TAG,
  initAuthRunId,
  loginAvailable,
} from './e2e/auth-state'
import { scaled } from './e2e/timeout-scale'

// Before Playwright forks workers, so auth-setup and every signed-in worker
// share one snapshot path (ADR-109).
initAuthRunId()

// Test-owned API stub for /pricing's server fetch (issue #1082). Fixed port
// so Next can take the origin as API_BASE_URL when both webServers start.
const E2E_API_STUB_ORIGIN = 'http://127.0.0.1:18091'
const ZH_ORIGIN = 'http://localhost:3001'
// The China edition server (#1424) and the request recorder its API_BASE_URL
// points at: the shell must render without enx-api, so the recorder must see
// nothing.
const CN_ORIGIN = 'http://localhost:3002'
const E2E_REQUEST_SENTINEL_ORIGIN = 'http://127.0.0.1:18092'

// Both Next servers share these (see the second server below for what differs).
const NEXT_ENV = {
  API_BASE_URL: E2E_API_STUB_ORIGIN,
  ENX_EXTENSION_ID: SITE.chromeExtensionId,
  ENX_EXTENSION_WEB_STORE_URL: SITE.chromeWebStoreUrl,
  CLERK_PUBLISHABLE_KEY:
    process.env.CLERK_PUBLISHABLE_KEY ||
    'pk_test_cmF0aW9uYWwtZGVlci00NDUwLmNsZXJrLmFjY291bnRzLmRldiQ',
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: '/sign-in',
  NEXT_PUBLIC_CLERK_SIGN_UP_URL: '/sign-up',
  NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL: '/app',
  NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL: '/app',
  CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY || 'sk_test_placeholder',
}

const SIGNED_IN_TAG_PATTERN = new RegExp(SIGNED_IN_TAG)

export default defineConfig({
  testDir: './e2e',
  // Load-aware (#1578): one scale, E2E_TIMEOUT_SCALE, for every timeout.
  timeout: scaled(30_000),
  expect: { timeout: scaled(5_000) },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    // ADR-109: signs in once per run and saves the session. Left out without
    // Clerk credentials; signed-in tests then skip with a stated reason.
    // No retries: a second attempt would be a second shared sign-in.
    ...(loginAvailable
      ? [
          {
            name: AUTH_SETUP_PROJECT,
            testMatch: /auth\.setup\.ts/,
            retries: 0,
            use: { ...devices['Desktop Chrome'] },
          },
        ]
      : []),
    {
      // Tests and describes tagged @signed-in run in `chromium-signed-in`.
      name: 'chromium',
      testIgnore: /ui-default-zh\.spec\.ts|cn-edition\.spec\.ts/,
      grepInvert: SIGNED_IN_TAG_PATTERN,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Loads the saved session. A failed setup blocks this project only.
      name: 'chromium-signed-in',
      testIgnore: /ui-default-zh\.spec\.ts|cn-edition\.spec\.ts/,
      grep: SIGNED_IN_TAG_PATTERN,
      dependencies: loginAvailable ? [AUTH_SETUP_PROJECT] : [],
      metadata: { loadsAuthState: true },
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // A server started with UI_DEFAULT_LANGUAGE=zh (ADR-106).
      name: 'chromium-default-zh',
      testMatch: /ui-default-zh\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: ZH_ORIGIN },
    },
    {
      // The China public review edition (#1424): EDITION=cn AUTH_PROVIDER=none
      // UI_DEFAULT_LANGUAGE=zh, no Clerk credentials.
      name: 'chromium-cn',
      testMatch: /cn-edition\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], baseURL: CN_ORIGIN },
    },
  ],
  webServer: [
    {
      command: 'node ./e2e/request-sentinel.mjs',
      url: `${E2E_REQUEST_SENTINEL_ORIGIN}/__sentinel/requests`,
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
      env: NEXT_ENV,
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
  ],
})
