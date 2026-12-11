// ADR-120: signs in once per run and saves the session the local extension
// suite's `chromium-signed-in` project restores. Only in the run when Clerk
// credentials exist; runs independently of the enx-ui suite's setup.

import { clerk } from '@clerk/testing/playwright'
import { test as setup } from '@playwright/test'
import { E2E_USER_EMAIL, UI_ORIGIN } from './auth'
import {
  CLERK_REQUESTS_ATTACHMENT,
  countClerkRequests,
  type ClerkRequestCounter,
} from './clerk-requests'
import { acquireTestingToken, hasClerkUser, signInMarked } from './clerk-signin'
import { authStatePath, writeStateAtomically } from './session-state'

setup('signs in once and saves the session', async ({ page }, testInfo) => {
  const requests: ClerkRequestCounter = { count: 0 }
  countClerkRequests(page.context(), requests)
  try {
    await acquireTestingToken()
    await page.goto(`${UI_ORIGIN}/`)
    await clerk.loaded({ page })
    // Once: the setup project has retries: 0 so the shared sign-in happens once.
    await signInMarked('setup', { page, emailAddress: E2E_USER_EMAIL })
    if (!(await hasClerkUser(page))) {
      throw new Error('Setup sign-in finished but window.Clerk.user is missing')
    }
    writeStateAtomically(authStatePath(), await page.context().storageState())
  } finally {
    await testInfo.attach(CLERK_REQUESTS_ATTACHMENT, {
      body: JSON.stringify({ count: requests.count }),
      contentType: 'application/json',
    })
  }
})
