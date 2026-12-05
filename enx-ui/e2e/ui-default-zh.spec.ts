import { expect, test } from '@playwright/test'

// ADR-106 / #1202: a deployment started with UI_DEFAULT_LANGUAGE=zh (the
// "chromium-default-zh" project's server) renders /welcome in Chinese for a
// visitor with no choice, offers English to an en-US browser, and records no
// choice until the offer is used.

const CHOICE = 'catglish_ui_language'
const choiceCookie = async (page: import('@playwright/test').Page) =>
  (await page.context().cookies()).find((c) => c.name === CHOICE)?.value

test.use({ locale: 'en-US', viewport: { width: 1280, height: 900 } })

// ADR-106 Decision 4: on this deployment Chinese is the unprefixed language
// and English lives under /en.
test.describe('the unprefixed language is Chinese', () => {
  test('/pricing is Chinese, /en/pricing is English, each naming itself canonical', async ({
    page,
  }) => {
    await page.goto('/pricing')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      /\/pricing$/
    )
    await expect(
      page.locator('link[rel="alternate"][hreflang="en"]')
    ).toHaveAttribute('href', /\/en\/pricing$/)

    await page.goto('/en/pricing')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      /\/en\/pricing$/
    )
  })

  test('the default language prefix redirects to the unprefixed URL, query kept', async ({
    page,
  }) => {
    await page.goto('/zh/pricing?ref=x')
    expect(new URL(page.url()).pathname).toBe('/pricing')
    expect(new URL(page.url()).search).toBe('?ref=x')

    await page.goto('/zh')
    expect(new URL(page.url()).pathname).toBe('/')
  })

  test('logo, footer and legal links stay in the page language', async ({
    page,
  }) => {
    await page.goto('/privacy')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(
      page
        .getByRole('banner')
        .getByRole('link', { name: /Catglish/ })
        .first()
    ).toHaveAttribute('href', '/')
    await expect(
      page.getByRole('contentinfo').getByRole('link', { name: '数据来源' })
    ).toHaveAttribute('href', '/data-sources')

    await page.goto('/en/privacy')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(
      page
        .getByRole('banner')
        .getByRole('link', { name: /Catglish/ })
        .first()
    ).toHaveAttribute('href', '/en')
  })

  test('the header switch records the choice and moves between / and /en', async ({
    page,
  }) => {
    await page.goto('/pricing')
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'English' })
      .click()
    await expect(page).toHaveURL(/\/en\/pricing$/)
    expect(await choiceCookie(page)).toBe('en')

    await page
      .getByRole('banner')
      .getByRole('button', { name: '简体中文' })
      .click()
    await expect(page).toHaveURL(/\/pricing$/)
    expect(await choiceCookie(page)).toBe('zh')
  })
})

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
