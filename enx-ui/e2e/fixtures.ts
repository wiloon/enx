// ADR-120: signed-in e2e uses a real Clerk *development* instance
// session, created with @clerk/testing. There is no test-only auth bypass in
// enx-ui. The `auth-setup` project signs in once per run and saves the session;
// the `chromium-signed-in` project loads it through `storageState`. A worker
// whose snapshot turns out unusable signs in again, at most once.

import { clerk, clerkSetup } from '@clerk/testing/playwright'
import { test as base, type BrowserContext, type Page } from '@playwright/test'
import {
  E2E_USER_EMAIL,
  authStatePath,
  LOGIN_SKIP_REASON,
  nextSignInStep,
  parseState,
  readStateText,
  skipWithoutLogin,
  writeStateAtomically,
  type StorageStateSnapshot,
} from './auth-state'
import {
  CLERK_REQUESTS_ATTACHMENT,
  countClerkRequests,
  type ClerkRequestCounter,
} from './clerk-requests'

export { E2E_USER_EMAIL, LOGIN_SKIP_REASON, skipWithoutLogin }

/** Fallback sign-ins this worker process has started (ADR-120: at most one). */
let fallbackSignIns = 0

/**
 * The one Node-side `clerk.signIn()` call site. Logs a credential-free marker
 * per call so a run's sign-in count can be read from its output.
 */
export async function signInOnce(
  page: Page,
  kind: 'setup' | 'fallback' | 'isolated'
): Promise<void> {
  console.log(`[e2e-clerk-signin] kind=${kind} pid=${process.pid}`)
  await clerk.signIn({ page, emailAddress: E2E_USER_EMAIL })
}

/** True once Clerk has loaded on `page` and reports a signed-in user. */
export async function hasClerkUser(page: Page): Promise<boolean> {
  try {
    await clerk.loaded({ page })
    return await page.evaluate(() =>
      Boolean((window as unknown as { Clerk?: { user?: unknown } }).Clerk?.user)
    )
  } catch {
    return false
  }
}

async function acquireTestingToken(): Promise<void> {
  try {
    await clerkSetup()
  } catch (error) {
    // A failed fetch is wrapped without the status or code the SDK retries.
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

/** Empties cookies and localStorage so a snapshot can be applied cleanly. */
async function resetState(context: BrowserContext, page: Page): Promise<void> {
  await context.clearCookies()
  await page.evaluate(() => window.localStorage.clear())
}

async function applyState(
  context: BrowserContext,
  page: Page,
  state: StorageStateSnapshot
): Promise<void> {
  await context.addCookies(state.cookies)
  const origin = new URL(page.url()).origin
  const entries = state.origins.find((o) => o.origin === origin)?.localStorage
  if (entries?.length) {
    await page.evaluate((items) => {
      for (const { name, value } of items)
        window.localStorage.setItem(name, value)
    }, entries)
  }
}

type TestFixtures = {
  /** Depend on this to run the test with `page` signed in to Clerk. */
  signedIn: void
  /** Raw text of the snapshot this test's context was created from. */
  loadedStateText: string | null
  /**
   * Running count of Clerk `GET /v1/client` requests in this test's context
   * (auto fixture). Register extra contexts with `countClerkRequests`.
   */
  clerkRequests: ClerkRequestCounter
}

type WorkerFixtures = {
  /**
   * Fetches this worker's Clerk Testing Token (bot-detection bypass) on first
   * call. CLERK_TESTING_TOKEN is process-local, so each worker that signs in
   * itself calls it; workers that only load the snapshot never do.
   */
  clerkTesting: () => Promise<void>
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  clerkTesting: [
    async ({}, provide) => {
      let pending: Promise<void> | null = null
      await provide(() => (pending ??= acquireTestingToken()))
    },
    { scope: 'worker' },
  ],

  // Counts only. Attached at teardown, so a failed attempt keeps its count.
  clerkRequests: [
    async ({ context }, provide, testInfo) => {
      const counter: ClerkRequestCounter = { count: 0 }
      countClerkRequests(context, counter)
      await provide(counter)
      await testInfo.attach(CLERK_REQUESTS_ATTACHMENT, {
        body: JSON.stringify({ count: counter.count }),
        contentType: 'application/json',
      })
    },
    { auto: true },
  ],

  // The signed-in project's contexts start from the latest valid snapshot,
  // read per test so a worker's fallback replacement reaches the next test.
  loadedStateText: async ({}, provide, testInfo) => {
    const wantsState = Boolean(testInfo.project.metadata.loadsAuthState)
    await provide(wantsState ? readStateText(authStatePath()) : null)
  },
  storageState: async ({ loadedStateText }, provide) => {
    await provide(parseState(loadedStateText) ?? undefined)
  },

  // `provide` is Playwright's fixture callback (usually named `use`), renamed
  // so react-hooks/rules-of-hooks does not mistake it for React's use().
  signedIn: async (
    { page, context, clerkTesting, loadedStateText, clerkRequests },
    provide
  ) => {
    // Depend on the counter so its listener is in place before page.goto.
    void clerkRequests
    const file = authStatePath()
    // The public landing page loads Clerk and does not redirect.
    await page.goto('/')
    let usable = await hasClerkUser(page)
    let reloadedLatest = false

    for (;;) {
      // A newer snapshot (another worker's fallback) may already be on disk.
      const latestText = readStateText(file)
      const latest = parseState(latestText)
      const step = nextSignInStep({
        usable,
        latestIsNewer: Boolean(latest) && latestText !== loadedStateText,
        reloadedLatest,
        fallbackSignIns,
      })
      if (step === 'ready') break
      if (step === 'reload') {
        reloadedLatest = true
        await resetState(context, page)
        await applyState(context, page, latest!)
        await page.reload()
        usable = await hasClerkUser(page)
        continue
      }
      if (step === 'fail') {
        throw new Error(
          `Clerk session unusable and this worker (pid ${process.pid}) already used its fallback sign-in; state file: ${file}`
        )
      }
      fallbackSignIns += 1
      await clerkTesting()
      await resetState(context, page)
      await page.reload()
      await signInOnce(page, 'fallback')
      if (!(await hasClerkUser(page))) {
        throw new Error(
          `Fallback sign-in finished but window.Clerk.user is missing (pid ${process.pid})`
        )
      }
      writeStateAtomically(file, await context.storageState())
      break
    }
    await provide()
  },
})

export { expect } from '@playwright/test'
