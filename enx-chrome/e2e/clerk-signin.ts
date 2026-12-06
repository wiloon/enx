import { clerk } from '@clerk/testing/playwright'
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
