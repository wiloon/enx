import { scaled } from './timeout-scale'
import { clerk } from '@clerk/testing/playwright'
import { signInMarked, signOutSettled } from './clerk-signin'
import { test, expect } from './new-user'
import { expectSharedUserStillSignedIn } from './shared-session-check'
import { loginAvailable, LOGIN_SKIP_REASON, UI_ORIGIN } from './auth'
import {
  enableLearningMode,
  getHighlightedWordsCount,
  openPopup,
  waitForContentScript,
} from './helpers'

test.describe('Account-owned review lists', { tag: '@isolated' }, () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  for (const signOutFrom of ['popup', 'website'] as const) {
    test(`${signOutFrom} sign-out clears active and stopped pages before another account signs in`, async ({
      browser,
      context,
      page,
      extensionId,
      signedIn: _signedIn,
      freshUsers,
    }) => {
      test.setTimeout(scaled(120_000))
      const otherAccount = await freshUsers.create()
      const stoppedPage = await context.newPage()
      await page.goto('/test-page.html?active')
      await enableLearningMode(page, extensionId)
      await waitForContentScript(page)
      await stoppedPage.goto('/test-page.html?stopped')
      await enableLearningMode(stoppedPage, extensionId)
      await waitForContentScript(stoppedPage)

      const control = await context.newPage()
      await openPopup(control, extensionId)
      const sendToPage = (url: string, action: string) =>
        control.evaluate(
          async ({ url, action }) => {
            const tab = (await chrome.tabs.query({})).find(
              tab => tab.url === url
            )
            if (!tab?.id) throw new Error('Article tab missing')
            return chrome.tabs.sendMessage(tab.id, { action })
          },
          { url, action }
        )
      await sendToPage(stoppedPage.url(), 'enxStop')

      const website = await context.newPage()
      await website.goto(UI_ORIGIN)
      await clerk.loaded({ page: website })
      if (signOutFrom === 'popup') {
        await control.getByRole('button', { name: 'Sign out' }).click()
        await expect(
          control.getByRole('button', { name: 'Sign in on the website' })
        ).toBeVisible()
      } else {
        await signOutSettled(website)
        // Live popup sync (ADR-036): the already-open control popup must show
        // the signed-out card without reopening or reloading that page.
        await expect(
          control.getByRole('button', { name: 'Sign in on the website' })
        ).toBeVisible({ timeout: scaled(30_000) })
      }
      // A website sign-out reaches the worker as a cookie burst: it waits for
      // the burst to settle, then retries the empty Clerk load with backoff
      // before it treats the session as gone, which can outlast 5s.
      await expect
        .poll(() => getHighlightedWordsCount(page), { timeout: scaled(30_000) })
        .toBe(0)
      await expect
        .poll(() => sendToPage(page.url(), 'getPageInfo'))
        .toMatchObject({ isEnxEnabled: false })

      // This test's own session is gone; the shared user's saved one is not.
      await expectSharedUserStillSignedIn(browser, UI_ORIGIN)

      await signInMarked('isolated', {
        page: website,
        emailAddress: otherAccount.email,
      })
      await expect(async () => {
        const current = await control.evaluate(() =>
          chrome.runtime.sendMessage({ type: 'validateSession' })
        )
        expect(current?.success).toBe(true)
        expect(current?.data?.email).toBe(otherAccount.email)
      }).toPass({ timeout: scaled(30_000) })
      if (signOutFrom === 'website') {
        // Same open popup: signed-in control returns without a reload.
        await expect(
          control.getByRole('button', { name: 'Sign out' })
        ).toBeVisible({ timeout: scaled(30_000) })
      }

      // Sign-in must leave both pages off. The new account has no review words.
      for (const article of [page, stoppedPage]) {
        expect(await sendToPage(article.url(), 'getPageInfo')).toMatchObject({
          isEnxEnabled: false,
        })
        await enableLearningMode(article, extensionId)
        expect(await getHighlightedWordsCount(article)).toBe(0)
      }
    })
  }
})
