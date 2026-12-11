import { defineConfig, devices } from '@playwright/test'
import type { ExtensionOptions } from './e2e/fixtures'
import { existsSync, mkdtempSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'
import {
  API_ORIGIN,
  EXTENSION_ID,
  FIXTURE_ORIGIN,
  loginAvailable,
  UI_ORIGIN,
} from './e2e/auth'
import {
  AUTH_SETUP_PROJECT,
  authStatePath,
  initAuthRunId,
  ISOLATED_SESSION_SPECS,
  ISOLATED_TAG,
  sharedSessionRequested,
  sharedSessionSpecs,
} from './e2e/session-state'
import { scaled } from './e2e/timeout-scale'

// ADR-120: before workers fork, so every process agrees on the snapshot path.
initAuthRunId()

// Specs that reuse the run's saved Clerk session run in `chromium-signed-in`,
// behind `auth-setup`. A setup failure blocks only them. The rest stay in
// `chromium`. The cases tagged @isolated (account-switch, and popup-login's
// sign-out) sign the shared user out or switch accounts, so they sign in per
// test and compare against the snapshot: only they run in `chromium-isolated`,
// behind `auth-setup`. The rest of popup-login stays in `chromium` and runs
// when setup fails. The fresh-user specs (new-user-welcome, invite-link,
// ai-word-and-credits) create their own users. Without Clerk credentials
// there is no setup and everything stays in `chromium`, signed-in specs
// skipping.
//
// On by default: the session-reuse probe proved that restoring the snapshot
// syncs into the extension (ADR-120). E2E_SHARED_SESSION=0 returns to a
// sign-in per test. The HomeLab config does not use this and keeps per-test
// sign-in.
const sharedSession = loginAvailable && sharedSessionRequested()
const sharedSessionMatch = sharedSession
  ? sharedSessionSpecs().map(name => `**/${name}`)
  : []
// The @isolated cases sign in per test, but compare against the snapshot after
// they sign out, so in a shared run they wait for `auth-setup` too.
const isolatedMatch = sharedSession
  ? ISOLATED_SESSION_SPECS.map(name => `**/${name}`)
  : []

// ADR-119: a throwaway enx-api database per run, never the developer's own.
// Set on process.env so workers (which re-load this file) see the same path.
process.env.E2E_DB_PATH ??= join(
  mkdtempSync(join(tmpdir(), 'enx-e2e-')),
  'enx.db'
)

// Same default as enx-api/Taskfile.yml. An explicit value wins; an empty one
// runs without ECDICT.
const defaultEcdictPath = join(homedir(), '.local/share/enx/ecdict/stardict.db')
if (process.env.ECDICT_DB_PATH === undefined && existsSync(defaultEcdictPath)) {
  process.env.ECDICT_DB_PATH = defaultEcdictPath
}

// Keep server logs outside Playwright's per-run artifact cleanup.
const serverCommand = (name: string, command: string) => {
  if (process.env.E2E_SERVER_LOGS === '1') return command
  const log = fileURLToPath(
    new URL(`./test-results/servers/${name}.log`, import.meta.url)
  )
  const quotedLog = `'${log.replaceAll("'", "'\\''")}'`
  return `mkdir -p "$(dirname ${quotedLog})" && ( ${command} ) >${quotedLog} 2>&1 || { status=$?; tail -n 50 ${quotedLog} >&2; exit $status; }`
}

/**
 * Playwright configuration for ENX Chrome Extension E2E tests (ADR-119).
 *
 *   pnpm build:e2e && pnpm test:e2e
 *
 * Drives dist-e2e/ against a LOCAL enx-api (:8091), and -- only when Clerk
 * credentials are set -- a local enx-ui (:3000) to sign in on. Signed-in specs
 * skip without them. See https://playwright.dev/docs/test-configuration
 */
export default defineConfig<ExtensionOptions>({
  testDir: './e2e',

  // Load-aware (#1578): one scale, E2E_TIMEOUT_SCALE, for every timeout.
  timeout: scaled(30_000),
  expect: { timeout: scaled(5_000) },

  // Homelab specs run against a live deployment via playwright.homelab.config.ts
  testIgnore: /homelab-.*\.spec\.ts/,

  // Run tests in files in parallel
  fullyParallel: false,

  // Fail the build on CI if you accidentally left test.only in the source code
  forbidOnly: !!process.env.CI,

  // Retry on CI only
  retries: process.env.CI ? 2 : 0,

  // Single worker since we're testing an extension
  workers: 1,

  // Reporter to use
  // 'list' for terminal output, 'html' for interactive HTML report
  reporter: [
    [process.env.CI ? 'github' : 'list'],
    ['./e2e/metrics-reporter.ts'],
  ],

  // Shared settings for all the projects below
  use: {
    // Base URL to use in actions like `await page.goto('/')`
    baseURL: FIXTURE_ORIGIN,

    // Keep a trace of every failed attempt. The runner on ser8 runs with
    // --retries=0, where 'on-first-retry' never records one (#839).
    trace: 'retain-on-failure',

    // Screenshot on failure
    screenshot: 'only-on-failure',

    // Video on failure
    video: 'retain-on-failure',
  },

  // Configure projects for major browsers
  projects: [
    {
      name: 'chromium',
      // A project's testIgnore replaces the top-level one.
      testIgnore: [/homelab-.*\.spec\.ts/, ...sharedSessionMatch],
      grepInvert: sharedSession ? new RegExp(ISOLATED_TAG) : undefined,
      use: {
        ...devices['Desktop Chrome'],
        // Headless by default (Chromium's new headless mode loads extensions,
        // see e2e/fixtures.ts). `pnpm test:e2e:headed` shows the windows.
        headless: true,
      },
    },
    ...(sharedSession
      ? [
          {
            name: AUTH_SETUP_PROJECT,
            testMatch: /auth\.setup\.ts/,
            // One shared sign-in: a retry would be a second one.
            retries: 0,
            use: { ...devices['Desktop Chrome'], headless: true },
          },
          {
            // Per-test sign-in (no sharedSessionFile), then a fresh context
            // restored from the shared snapshot checks it survived.
            name: 'chromium-isolated',
            testMatch: isolatedMatch,
            grep: new RegExp(ISOLATED_TAG),
            dependencies: [AUTH_SETUP_PROJECT],
            use: { ...devices['Desktop Chrome'], headless: true },
          },
          {
            name: 'chromium-signed-in',
            testMatch: sharedSessionMatch,
            dependencies: [AUTH_SETUP_PROJECT],
            use: {
              ...devices['Desktop Chrome'],
              headless: true,
              sharedSessionFile: authStatePath(),
            },
          },
        ]
      : []),
  ],

  // Folder for test artifacts such as screenshots, videos, traces, etc.
  outputDir: 'test-results/artifacts/',

  // Run your local dev server before starting the tests
  webServer: [
    {
      command: serverCommand(
        'ai',
        'HOST=127.0.0.1 node ../enx-fake-ai/server.mjs'
      ),
      url: 'http://127.0.0.1:12113/health',
      reuseExistingServer: false,
      timeout: scaled(10000),
    },
    {
      command: serverCommand('stripe', 'node e2e/fake-stripe/server.mjs'),
      url: 'http://127.0.0.1:12112/health',
      reuseExistingServer: false,
      timeout: scaled(10000),
    },
    {
      // Backend API server (enx-api); ECDICT_DB_PATH points at a local ECDICT
      // SQLite file for translation tests. Never reused: an enx-api already on
      // that port is the developer's, with their real database. The port is
      // the one dist-e2e calls (the development target). `-c config.toml`
      // pins the repo config: without it viper checks /usr/local/etc/enx/ and
      // ~/.enx/ first, and a stale config there (no [clerk] section) makes
      // every signed-in request fail with 503 "auth service unavailable".
      // APP_FRONTEND_BASE_URL points invite links and Stripe return URLs at
      // the local enx-ui. The free daily lookup quota is raised the way
      // production's is (ADR-079 Decision 8): a prefetch spends one per
      // highlighted word, and the shared test user would hit 200 in a few
      // page loads.
      command: serverCommand(
        'enx-api',
        `cd ../enx-api && ENX_PORT=${new URL(API_ORIGIN).port} ENX_DEV_MODE=true APP_FRONTEND_BASE_URL=${UI_ORIGIN} STRIPE_QUOTA_DICTIONARY_LOOKUP_DAILY_FREE=20000 SENTENCE_TRANSLATE_PROVIDER=deepseek SENTENCE_TRANSLATE_DEEPSEEK_BASE_URL=http://127.0.0.1:12113 DEEPSEEK_API_KEY=fake ACCOUNT_EMAIL_HMAC_KEY=local-e2e-email-hmac-key STRIPE_API_BASE_URL=http://127.0.0.1:12112 STRIPE_SECRET_KEY=sk_test_local_e2e STRIPE_WEBHOOK_SECRET=whsec_local_e2e STRIPE_PORTAL_CONFIGURATION_ID= STRIPE_PORTAL_RESTRICTED_CONFIGURATION_ID= DB_PATH=${process.env.E2E_DB_PATH} ECDICT_DB_PATH=\${ECDICT_DB_PATH:-} go run . -c config.toml`
      ),
      url: `${API_ORIGIN}/api/version`,
      reuseExistingServer: false,
      timeout: scaled(60000), // `go run` compiles first
      stdout: 'pipe',
      stderr: 'pipe',
    },
    // The site the signed-in specs sign in on; the extension syncs its Clerk
    // session from here. Needs the same CLERK_SECRET_KEY (clerkMiddleware).
    ...(loginAvailable
      ? [
          {
            // `exec next`, not `pnpm dev`: pnpm 12 starts the script in its
            // own process group, so Playwright's teardown (kill the shell's
            // group) orphaned `next`, which kept the stdio pipes open and
            // hung the run forever after the last test.
            // ENX_EXTENSION_ID is the one manifest.json's `key` fixes, so the
            // reader's web-to-extension channel (ADR-019) reaches dist-e2e.
            command: serverCommand(
              'enx-ui',
              `cd ../enx-ui && API_BASE_URL=${API_ORIGIN} ENX_EXTENSION_ID=${EXTENSION_ID} exec ./node_modules/.bin/next dev --turbopack`
            ),
            url: UI_ORIGIN,
            reuseExistingServer: !process.env.CI,
            timeout: scaled(120000),
          },
        ]
      : []),
    {
      // Frontend test fixtures server
      command: serverCommand(
        'fixtures',
        `npx http-server e2e/test-fixtures -p ${new URL(FIXTURE_ORIGIN).port} --silent`
      ),
      url: FIXTURE_ORIGIN,
      // Not reused: a busy port must fail loudly, not serve someone else's pages
      reuseExistingServer: false,
      timeout: scaled(10000),
    },
  ],
})
