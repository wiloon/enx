// ADR-109: signs in once per run and saves the session the local extension
// suite's `chromium-signed-in` project restores. Only in the run when Clerk
// credentials exist; runs independently of the enx-ui suite's setup.

import { clerk, clerkSetup } from '@clerk/testing/playwright'
import { test as setup } from '@playwright/test'
import { E2E_USER_EMAIL, UI_ORIGIN } from './auth'
import { signInMarked } from './clerk-signin'
import { authStatePath, writeStateAtomically } from './session-state'

setup('signs in once and saves the session', async ({ page }) => {
  await clerkSetup()
  await page.goto(`${UI_ORIGIN}/`)
  await clerk.loaded({ page })
  // clerk.signIn fails now and then with an empty "Failed to sign in" error.
  await setup
    .expect(async () => {
      await signInMarked('setup', { page, emailAddress: E2E_USER_EMAIL })
    })
    .toPass({ intervals: [1_000, 2_000, 5_000], timeout: 60_000 })
  const hasUser = await page.evaluate(
    () => (window as { Clerk?: { user?: unknown } }).Clerk?.user != null
  )
  if (!hasUser) {
    throw new Error('Setup sign-in finished but window.Clerk.user is missing')
  }
  writeStateAtomically(authStatePath(), await page.context().storageState())
})
