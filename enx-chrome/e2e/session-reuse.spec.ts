import { scaled } from './timeout-scale'
import { clerk } from '@clerk/testing/playwright'
import { hasClerkUser } from './clerk-signin'
import { test, expect, restoreSharedSession } from './fixtures'
import { E2E_USER_EMAIL, loginAvailable, LOGIN_SKIP_REASON } from './auth'

// ADR-109 probe: a brand-new persistent profile, given only the saved
// snapshot, must reach a session the extension syncs and enx-api accepts --
// no Clerk sign-in in this test.
test.describe('Shared Clerk session', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('a new profile restored from the snapshot passes validateSession for the shared user', async ({
    context,
    extensionId,
    uiOrigin,
    sharedSessionFile,
    clerkTesting: _clerkTesting,
  }) => {
    test.skip(
      !sharedSessionFile,
      'runs in the chromium-signed-in project, after auth-setup'
    )
    test.setTimeout(scaled(120_000))
    await restoreSharedSession(context, uiOrigin, sharedSessionFile!)

    const site = await context.newPage()
    await site.goto(`${uiOrigin}/`)
    await clerk.loaded({ page: site })
    expect(await hasClerkUser(site)).toBe(true)

    const popup = await context.newPage()
    await popup.goto(`chrome-extension://${extensionId}/popup.html`)
    await expect(async () => {
      const result = await popup.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'validateSession' })
      )
      expect(result?.success, JSON.stringify(result)).toBe(true)
      expect(result?.data?.email).toBe(E2E_USER_EMAIL)
    }).toPass({ timeout: scaled(30_000) })
  })
})
