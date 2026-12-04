import { expect, test } from '@playwright/test'

// ADR-106 / #1202: a deployment started with UI_DEFAULT_LANGUAGE=zh (the
// "chromium-default-zh" project's server) renders /welcome in Chinese for a
// visitor with no choice, offers English to an en-US browser, and records no
// choice until the offer is used.

const CHOICE = 'catglish_ui_language'
const choiceCookie = async (page: import('@playwright/test').Page) =>
  (await page.context().cookies()).find((c) => c.name === CHOICE)?.value

test.use({ locale: 'en-US', viewport: { width: 1280, height: 900 } })

test('a fresh en-US visitor gets Chinese, the English offer and no choice cookie until activation', async ({
  page,
}) => {
  await page.goto('/welcome')

  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await expect(
    page.getByRole('heading', { name: '欢迎使用 Catglish', exact: true })
  ).toBeVisible()
  const bar = page.getByTestId('ui-language-bar')
  await expect(bar).toBeVisible()
  expect(await choiceCookie(page)).toBeUndefined()

  await bar.getByRole('button', { name: 'View this page in English' }).click()

  await expect(
    page.getByRole('heading', { name: 'Welcome to Catglish', exact: true })
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(await choiceCookie(page)).toBe('en')
  await expect(bar).toHaveCount(0)
})
