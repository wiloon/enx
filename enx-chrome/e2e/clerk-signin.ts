import { clerk, clerkSetup } from '@clerk/testing/playwright'
import type { Page } from '@playwright/test'

/** Why a Node-side sign-in happens, for the credential-free run marker. */
export type SignInKind = 'setup' | 'fallback' | 'per-test' | 'isolated'

/**
 * The one place the suite calls `clerk.signIn`. It logs a credential-free
 * marker per call (retries included) so a run's sign-ins can be counted:
 * `grep -c e2e-clerk-signin`.
 */
export async function signInMarked(
  kind: SignInKind,
  params: { page: Page; emailAddress: string }
): Promise<void> {
  console.log(`[e2e-clerk-signin] kind=${kind}`)
  await clerk.signIn(params)
}

/** Whether Clerk has loaded on `page` with a signed-in user. */
export async function hasClerkUser(page: Page): Promise<boolean> {
  return page.evaluate(
    () => (window as { Clerk?: { user?: unknown } }).Clerk?.user != null
  )
}

/**
 * `clerkSetup()` with one retry: a failed Testing Token fetch is wrapped
 * without the status or code the SDK retries on (same as enx-ui's fixtures).
 */
export async function acquireTestingToken(): Promise<void> {
  try {
    await clerkSetup()
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.name !== 'ClerkAPIResponseError' ||
      !('status' in error) ||
      error.status !== undefined
    ) {
      throw error
    }
    await clerkSetup()
  }
}
