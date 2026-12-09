import { clerk, clerkSetup } from '@clerk/testing/playwright'
import { expect, type Page } from '@playwright/test'

/** Why a Node-side sign-in happens, for the credential-free run marker. */
export type SignInKind = 'setup' | 'fallback' | 'per-test' | 'isolated'

/**
 * The one place the suite calls `clerk.signIn`. It logs a credential-free
 * marker per call (retries included) so a run's sign-ins can be counted:
 * `grep -c e2e-clerk-signin`.
 */
export async function signInMarked(
  kind: SignInKind,
  params:
    | { page: Page; emailAddress: string }
    | {
        page: Page
        signInParams: { strategy: 'ticket'; ticket: string }
      }
): Promise<void> {
  console.log(`[e2e-clerk-signin] kind=${kind}`)
  // clerk.signIn is overloaded: a union argument matches neither overload.
  if ('emailAddress' in params) await clerk.signIn(params)
  else await clerk.signIn(params)
}

/**
 * Sign the website out, safe across the navigation it causes. Use it instead
 * of `clerk.signOut`, which awaits `Clerk.signOut()` inside the page: Clerk
 * ends the sign-out by navigating to its after-sign-out URL, and on a loaded
 * host that navigation lands first and destroys the evaluate's execution
 * context (#1489, #1578). The user clears about a second before that
 * navigation starts, so "no user" alone is not settled either: a `goto` in
 * between is aborted by it. This starts the sign-out without awaiting it in
 * the page, sends it to a marked URL, waits for that URL, then for Clerk
 * loaded with no user in the new document.
 */
export async function signOutSettled(page: Page): Promise<void> {
  await clerk.loaded({ page })
  const marker = `e2e-signed-out=${Date.now()}`
  await page.evaluate(redirectUrl => {
    void (
      window as {
        Clerk?: { signOut(options: { redirectUrl: string }): Promise<void> }
      }
    ).Clerk?.signOut({ redirectUrl })
  }, `/?${marker}`)
  await page.waitForURL(url => url.search.includes(marker))
  await expect
    .poll(() =>
      page
        .evaluate(() => {
          const c = (window as { Clerk?: { loaded?: boolean; user?: unknown } })
            .Clerk
          return c?.loaded === true && c.user == null
        })
        // Mid-navigation: the old document is gone, the new one not ready.
        .catch(() => false)
    )
    .toBe(true)
  await page.waitForLoadState('load')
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
