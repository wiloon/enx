import type { Locator, Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { applyColourScheme } from './theme'

// The "Send feedback" entry in the site footer and at the end of every help
// page (#1804, ADR-076 Decision 10). Each trigger is scoped to its landmark:
// the footer is `contentinfo`, the help-page entry sits inside `<main>`.

const SUPPORT_EMAIL = 'support@catglish.com'

const feedbackDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Send feedback' })

// The entry ignores activation while auth is loading, so retry until it opens.
async function openEntry(page: Page, trigger: Locator) {
  await expect(async () => {
    await trigger.press('Enter')
    await expect(feedbackDialog(page)).toBeVisible({ timeout: 1000 })
  }).toPass()
}

async function expectSignedOutActions(page: Page, signInHref: string) {
  const dialog = feedbackDialog(page)
  await expect(
    dialog.getByRole('link', { name: 'Sign in to send feedback' })
  ).toHaveAttribute('href', signInHref)
  await expect(
    dialog.getByRole('link', { name: SUPPORT_EMAIL })
  ).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
}

test.describe('feedback entry (signed out)', () => {
  for (const [landmark, path, other] of [
    ['contentinfo', '/help', 'main'],
    ['main', '/help/install', 'contentinfo'],
  ] as const) {
    test(`${landmark} entry offers sign-in and email with keyboard containment`, async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const feedbackRequests: string[] = []
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/feedback')
          feedbackRequests.push(request.url())
      })
      await page.goto(path)
      const trigger = page
        .getByRole(landmark)
        .getByRole('button', { name: 'Send feedback' })
      const dialog = feedbackDialog(page)
      await openEntry(page, trigger)
      await expectSignedOutActions(
        page,
        `/sign-in?redirect_url=${encodeURIComponent(path)}`
      )
      const close = dialog.getByRole('button', { name: 'Close' })
      const signIn = dialog.getByRole('link', {
        name: 'Sign in to send feedback',
      })
      const email = dialog.getByRole('link', { name: SUPPORT_EMAIL })
      const copy = dialog.getByRole('button', { name: 'Copy support email' })
      await expect(email).toBeVisible()
      await expect(close).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(copy).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('status')).toHaveText('Copied')
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SUPPORT_EMAIL)
      await page.keyboard.press('Tab')
      await expect(close).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(signIn).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(email).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(copy).toBeFocused()
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%'
      })
      for (const theme of ['light', 'dark'] as const) {
        await applyColourScheme(page, theme)
        expect(
          await dialog.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight
          )
        ).toBe(true)
        for (const control of [close, signIn, email, copy]) {
          await expect(control).toBeInViewport({ ratio: 1 })
        }
        expect(await copy.evaluate((el) => el.matches(':focus-visible'))).toBe(
          true
        )
      }
      await page.evaluate(() => {
        document.documentElement.style.fontSize = ''
      })
      await page
        .getByRole(other)
        .getByRole('button', { name: 'Send feedback' })
        .dispatchEvent('click')
      await expect(page.getByRole('dialog')).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await trigger.press('Space')
      await expect(close).toBeFocused()
      await close.click()
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      expect(feedbackRequests).toEqual([])
    })
  }
})

test.describe('feedback entry (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('the entry inside <main> on a help page opens the feedback form', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await page.goto('/help/get-started')
    await openEntry(
      page,
      page.getByRole('main').getByRole('button', { name: 'Send feedback' })
    )

    await expect(
      feedbackDialog(page).getByRole('textbox', { name: 'Your feedback' })
    ).toBeVisible()
  })
})
