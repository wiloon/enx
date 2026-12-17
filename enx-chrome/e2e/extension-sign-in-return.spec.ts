import { createClerkClient } from '@clerk/backend'
import type { Page } from '@playwright/test'
import { scaled } from './timeout-scale'
import {
  loginAvailable,
  LOGIN_SKIP_REASON,
  FIXTURE_ORIGIN,
  UI_ORIGIN,
} from './auth'
import { signInMarked } from './clerk-signin'
import { frontendApiOrigin, signInWithTicket } from './clerk-rate-limit'
import { awaitValidSession, openPopup } from './helpers'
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
    // A Backend API ticket keeps the marked sign-in and lets a Backend API
    // failure reach the test as the SDK threw it.
    const clerkClient = createClerkClient({
      secretKey: process.env.CLERK_SECRET_KEY!,
    })
    await signInWithTicket(
      login,
      clerkOrigin,
      async () =>
        (
          await clerkClient.signInTokens.createSignInToken({
            userId: user.id,
            expiresInSeconds: 300,
          })
        ).token,
      ticket =>
        signInMarked('isolated', {
          page: login,
          signInParams: { strategy: 'ticket', ticket },
        })
    )

    // Observed (2026-12-07): the ticket sign-in succeeds but leaves the tab on
    // /sign-in?src=extension&redirect_url=%2Fextension%2Fconnected; the sign-in
    // widget's own redirect never runs, so this spec starts at the arrival.
    // Setup: go to the return page the way the widget would. Record the commit
    // first: the extension may close the tab as soon as the page loads, which
    // rejects any wait still pending.
    let committed = false
    login.on('framenavigated', frame => {
      if (
        frame === login.mainFrame() &&
        new URL(frame.url()).pathname === '/extension/connected'
      ) {
        committed = true
      }
    })
    await login
      .goto(`${UI_ORIGIN}/extension/connected`, { waitUntil: 'commit' })
      .catch((error: unknown) => {
        if (!login.isClosed()) throw error
      })

    await expect
      .poll(() => login.isClosed(), { timeout: scaled(30_000) })
      .toBe(true)
    // The tab closing is no proof the return page loaded; the commit is.
    expect(committed).toBe(true)
    await expect.poll(activeTabId, { timeout: scaled(15_000) }).toBe(origin.id)

    await awaitValidSession(popup, user.email)
    await popup.close()

    const reopened = await context.newPage()
    await openPopup(reopened, extensionId)
    await expect(
      reopened.getByRole('button', { name: 'Sign out' })
    ).toBeVisible({
      timeout: scaled(30_000),
    })
    await expect(
      reopened.getByRole('button', { name: 'Sign in on the website' })
    ).toHaveCount(0)
  })
})
