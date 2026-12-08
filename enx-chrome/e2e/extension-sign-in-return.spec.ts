import type { Page } from '@playwright/test'
import { scaled } from './timeout-scale'
import {
  loginAvailable,
  LOGIN_SKIP_REASON,
  FIXTURE_ORIGIN,
  UI_ORIGIN,
} from './auth'
import { signInMarked } from './clerk-signin'
import {
  frontendApiOrigin,
  withObservedRateLimit,
  withRateLimitRetry,
} from './clerk-rate-limit'
import { openPopup } from './helpers'
import { test, expect } from './new-user'

// ADR-020: the popup asks the service worker to open the website sign-in tab;
// when /extension/connected reports the sign-in, the worker closes that tab
// and switches back to the tab the user came from.
test.describe('Extension sign-in return', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  // Room for one permitted rate-limit wait (30s) per Clerk call, and no
  // whole-test retry: a retry would be a second sign-in.
  test.setTimeout(scaled(240_000))
  test.describe.configure({ retries: 0 })
  test.use({ retryClerkRateLimits: true })

  test('Extension sign-in returns to the origin tab after arrival', async ({
    page: article,
    context,
    extensionId,
    freshUsers,
  }) => {
    const user = await freshUsers.create()

    // The origin tab is a separate article tab; the popup sits next to it, so
    // closing the login tab alone would select the popup, not the article.
    await article.goto(`${FIXTURE_ORIGIN}/test-page.html`)
    const popup = await context.newPage()
    await openPopup(popup, extensionId)
    const signInButton = popup.getByRole('button', {
      name: 'Sign in on the website',
    })
    await expect(signInButton).toBeVisible({ timeout: scaled(15_000) })

    const origin = await popup.evaluate(
      async url => (await chrome.tabs.query({ url }))[0],
      `${FIXTURE_ORIGIN}/*`
    )
    const activeTabId = () =>
      popup.evaluate(
        async windowId =>
          (await chrome.tabs.query({ active: true, windowId }))[0]?.id,
        origin.windowId
      )

    // The worker records the active tab as the origin: put the article there,
    // then click through the DOM so the popup tab stays in the background.
    await article.bringToFront()
    await signInButton.evaluate(button => (button as HTMLElement).click())
    // The install also opens a welcome tab, so pick the tab by its URL.
    let login!: Page
    await expect
      .poll(
        () => {
          const found = context
            .pages()
            .find(p => p.url().startsWith(`${UI_ORIGIN}/sign-in`))
          if (found) login = found
          return Boolean(found)
        },
        { timeout: scaled(30_000) }
      )
      .toBe(true)
    const loginUrl = new URL(login.url())
    expect(loginUrl.pathname).toBe('/sign-in')
    expect(loginUrl.searchParams.get('src')).toBe('extension')

    const clerkOrigin = frontendApiOrigin(process.env.CLERK_PUBLISHABLE_KEY!)
    await withRateLimitRetry(
      () =>
        withObservedRateLimit(login, clerkOrigin, () =>
          signInMarked('isolated', { page: login, emailAddress: user.email })
        ),
      '/v1/client/sign_ins'
    )

    // Observed (2026-12-07): the ticket sign-in succeeds but leaves the tab on
    // /sign-in?src=extension&redirect_url=%2Fextension%2Fconnected; the sign-in
    // widget's own redirect never runs, so this spec starts at the arrival.
    // Setup: go to the return page the way the widget would. Arm the wait
    // first: the extension may close the tab as soon as the page loads.
    const arrived = login.waitForURL(
      url => url.pathname === '/extension/connected',
      { waitUntil: 'commit', timeout: scaled(30_000) }
    )
    const ignoreClosedTab = (error: unknown) => {
      if (!login.isClosed()) throw error
    }
    arrived.catch(() => undefined)
    await login
      .goto(`${UI_ORIGIN}/extension/connected`, { waitUntil: 'commit' })
      .catch(ignoreClosedTab)
    await arrived.catch(ignoreClosedTab)

    await expect
      .poll(() => login.isClosed(), { timeout: scaled(30_000) })
      .toBe(true)
    await expect.poll(activeTabId, { timeout: scaled(15_000) }).toBe(origin.id)

    await expect(popup.getByRole('button', { name: 'Sign out' })).toBeVisible({
      timeout: scaled(30_000),
    })
    await expect(async () => {
      const result = await popup.evaluate(() =>
        chrome.runtime.sendMessage({ type: 'validateSession' })
      )
      expect(result?.success, JSON.stringify(result)).toBe(true)
      expect(result?.data?.email).toBe(user.email)
    }).toPass({ timeout: scaled(30_000) })
  })
})
