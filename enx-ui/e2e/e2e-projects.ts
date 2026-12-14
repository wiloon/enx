// Config-time: the Playwright project list as a pure function of whether Clerk
// credentials are available, so Jest can check both layouts.

import {
  devices,
  type PlaywrightTestOptions,
  type Project,
} from '@playwright/test'
import { AUTH_SETUP_PROJECT, MOBILE_TAG, SIGNED_IN_TAG } from './auth-state'

// Shared with playwright.config.ts: the project baseURLs and the web servers
// are the same origins.
export const ZH_ORIGIN = 'http://localhost:3001'
// The China edition server (#1424).
export const CN_ORIGIN = 'http://localhost:3002'
// The server with SENTRY_DSN set (#1651); only sentry.spec.ts uses it.
export const SENTRY_ORIGIN = 'http://localhost:3003'

const SIGNED_IN_TAG_PATTERN = new RegExp(SIGNED_IN_TAG)
const MOBILE_TAG_PATTERN = new RegExp(MOBILE_TAG)

export function e2eProjects({
  loginAvailable,
  includeMobile,
}: {
  loginAvailable: boolean
  // Mobile width is paused while #1913 is not planned: without this, tests
  // tagged @mobile run in no project. playwright.config.ts sets it from
  // E2E_MOBILE=1.
  includeMobile: boolean
}): Project<PlaywrightTestOptions>[] {
  const skipMobile = includeMobile ? [] : [MOBILE_TAG_PATTERN]
  return [
    // ADR-120: signs in once per run and saves the session. Left out without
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
      grepInvert: [SIGNED_IN_TAG_PATTERN, ...skipMobile],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Loads the saved session. A failed setup blocks this project only.
      name: 'chromium-signed-in',
      testIgnore: /ui-default-zh\.spec\.ts|cn-edition\.spec\.ts/,
      grep: SIGNED_IN_TAG_PATTERN,
      grepInvert: skipMobile,
      dependencies: loginAvailable ? [AUTH_SETUP_PROJECT] : [],
      metadata: { loadsAuthState: true },
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // A server started with UI_DEFAULT_LANGUAGE=zh (ADR-106).
      name: 'chromium-default-zh',
      testMatch: /ui-default-zh\.spec\.ts/,
      grepInvert: skipMobile,
      use: { ...devices['Desktop Chrome'], baseURL: ZH_ORIGIN },
    },
    {
      // The China public review edition (#1424): EDITION=cn AUTH_PROVIDER=none
      // UI_DEFAULT_LANGUAGE=zh, no Clerk credentials.
      name: 'chromium-cn',
      testMatch: /cn-edition\.spec\.ts/,
      grepInvert: skipMobile,
      use: { ...devices['Desktop Chrome'], baseURL: CN_ORIGIN },
    },
  ]
}
