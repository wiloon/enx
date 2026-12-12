import type { Locator, Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'

// The "Send feedback" entry in the site footer and at the end of every help
// page (#1804, ADR-076 Decision 10). Each trigger is scoped to its landmark:
// the footer is `contentinfo`, the help-page entry sits inside `<main>`.

const SUPPORT_MAILTO = 'mailto:support@catglish.com'

const feedbackDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Send feedback' })

// The entry ignores clicks while auth is loading, so click until it opens.
async function openEntry(page: Page, landmark: Locator) {
  await expect(async () => {
    await landmark.getByRole('button', { name: 'Send feedback' }).click()
    await expect(feedbackDialog(page)).toBeVisible({ timeout: 1000 })
  }).toPass()
}

async function expectSignedOutActions(page: Page, signInHref: string) {
  const dialog = feedbackDialog(page)
  await expect(
    dialog.getByRole('link', { name: 'Sign in to send feedback' })
  ).toHaveAttribute('href', signInHref)
  await expect(dialog.getByRole('link', { name: 'Email us' })).toHaveAttribute(
    'href',
    SUPPORT_MAILTO
  )
}

test.describe('feedback entry (signed out)', () => {
  test('the footer entry on /help offers sign-in and email', async ({
    page,
  }) => {
    await page.goto('/help')
    await openEntry(page, page.getByRole('contentinfo'))
    await expectSignedOutActions(page, '/sign-in?redirect_url=%2Fhelp')
  })

  test('the entry inside <main> on /help/install returns to that page after sign-in', async ({
    page,
  }) => {
    await page.goto('/help/install')
    const main = page.getByRole('main')
    await expect(main.getByText('Something unclear or broken?')).toBeVisible()
    await openEntry(page, main)
    await expectSignedOutActions(
      page,
      '/sign-in?redirect_url=%2Fhelp%2Finstall'
    )
  })
})

test.describe('feedback entry (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('the entry inside <main> on a help page opens the feedback form', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await page.goto('/help/get-started')
    await openEntry(page, page.getByRole('main'))

    await expect(
      feedbackDialog(page).getByRole('textbox', { name: 'Your feedback' })
    ).toBeVisible()
  })
})
