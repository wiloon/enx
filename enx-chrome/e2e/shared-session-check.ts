import { clerk } from '@clerk/testing/playwright'
import type { Browser } from '@playwright/test'
import { E2E_USER_EMAIL } from './auth'
import {
  CLERK_REQUESTS_ATTACHMENT,
  countClerkRequests,
  type ClerkRequestCounter,
} from './clerk-requests'
import { hasClerkUser } from './clerk-signin'
import { expect, test } from './fixtures'
import {
  authStatePath,
  parseState,
  readStateText,
  sharedSessionRequested,
} from './session-state'

/**
 * ADR-120: whether this run signed in once and saved a snapshot. Only then do
 * the isolated specs have a shared user to check.
 */
export function sharedSessionEnabled(): boolean {
  return sharedSessionRequested()
}

/**
 * The isolated specs sign the shared user out (or switch accounts) in their
 * own per-test session. Call this after that: a fresh browser context given
 * only the snapshot `auth-setup` saved before the sign-out must still have the
 * shared user, with no sign-in here. No-op when the run has no snapshot.
 */
export async function expectSharedUserStillSignedIn(
  browser: Browser,
  uiOrigin: string
): Promise<void> {
  if (!sharedSessionEnabled()) return
  const file = authStatePath()
  const snapshot = parseState(readStateText(file))
  expect(snapshot, `shared snapshot ${file} must exist`).not.toBeNull()
  const context = await browser.newContext({ storageState: snapshot! })
  const requests: ClerkRequestCounter = { count: 0 }
  countClerkRequests(context, requests)
  try {
    const page = await context.newPage()
    await page.goto(`${uiOrigin}/`)
    await clerk.loaded({ page })
    expect(await hasClerkUser(page)).toBe(true)
    expect(
      await page.evaluate(
        () =>
          (
            window as {
              Clerk?: {
                user?: { primaryEmailAddress?: { emailAddress?: string } }
              }
            }
          ).Clerk?.user?.primaryEmailAddress?.emailAddress
      )
    ).toBe(E2E_USER_EMAIL)
  } finally {
    // A second attachment: the reporter sums every one with this name.
    await test.info().attach(CLERK_REQUESTS_ATTACHMENT, {
      body: JSON.stringify({ count: requests.count }),
      contentType: 'application/json',
    })
    await context.close()
  }
}
