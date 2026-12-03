import { test, expect, type Page } from '@playwright/test'
import { NAVIGATION_PROGRESS_SHOW_DELAY_MS } from '../src/lib/navigationProgress'

// ADR-096 in a real browser: the legal pages in both languages under their
// own URLs and <html lang>, the switch, and everything else staying English.

const CHOICE = 'catglish_ui_language'

async function cookieNames(page: Page) {
  return (await page.context().cookies()).map((c) => c.name)
}

for (const path of ['/privacy', '/terms', '/refund']) {
  test(`${path} is English and /zh${path} Chinese, each with its <html lang>`, async ({
    page,
  }) => {
    await page.goto(path)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('footer')).toContainText('Privacy Policy')

    await page.goto(`/zh${path}`)
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator('footer')).toContainText('隐私政策')
  })
}

test('/en/privacy redirects to /privacy', async ({ page }) => {
  const response = await page.request.get('/en/privacy', { maxRedirects: 0 })
  expect([307, 308]).toContain(response.status())
  expect(new URL(response.headers()['location'], 'http://x').pathname).toBe(
    '/privacy'
  )

  await page.goto('/en/privacy')
  expect(new URL(page.url()).pathname).toBe('/privacy')
})

test('a browser that asks for Chinese still gets English, with no language redirect', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'zh-CN' })
  const page = await context.newPage()
  const response = await page.goto('/privacy')
  // A fresh browser on a Clerk development instance may take Clerk's
  // handshake round trip first; what must not appear is a language prefix.
  const chain: string[] = []
  for (let r = response!.request(); r; r = r.redirectedFrom()!) {
    chain.push(new URL(r.url()).pathname)
    if (!r.redirectedFrom()) break
  }
  expect(chain.filter((p) => /^\/(zh|en)(\/|$)/.test(p))).toEqual([])
  expect(new URL(page.url()).pathname).toBe('/privacy')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await context.close()
})

test('opening /zh/privacy sets no language cookie', async ({ page }) => {
  await page.goto('/zh/privacy')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  const names = await cookieNames(page)
  expect(names).not.toContain(CHOICE)
  expect(names).not.toContain('NEXT_LOCALE')
})

test('the header switch takes /privacy to /zh/privacy and back, recording the choice', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/privacy')
  await page
    .getByRole('banner')
    .getByRole('button', { name: '简体中文' })
    .click()
  await expect(page).toHaveURL(/\/zh\/privacy$/)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await expect(
    page.getByRole('navigation', { name: '主导航' }).getByRole('link', {
      name: '帮助',
    })
  ).toBeVisible()
  expect(
    (await page.context().cookies()).find((c) => c.name === CHOICE)?.value
  ).toBe('zh')

  await page
    .getByRole('banner')
    .getByRole('button', { name: 'English' })
    .click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page).not.toHaveURL(/\/zh\//)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(
    (await page.context().cookies()).find((c) => c.name === CHOICE)?.value
  ).toBe('en')
})

test('the mobile menu switch takes /terms to /zh/terms', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/terms')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page
    .getByRole('navigation', { name: 'Menu' })
    .getByRole('button', { name: '简体中文' })
    .click()
  await expect(page).toHaveURL(/\/zh\/terms$/)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await expect(page.getByRole('button', { name: '打开菜单' })).toBeVisible()
})

test('with the choice set to Chinese, /help is still English', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
  await page.goto('/help')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(
    page.getByRole('banner').getByRole('link', { name: 'Sign in' })
  ).toBeVisible()
  await expect(page.locator('footer')).toContainText('Privacy Policy')
})

test('/ is the English landing page and /zh the Chinese one', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Read English in English'
  )
  await expect(page.getByText('用英文读懂英文')).toHaveCount(0)
  await expect(page).toHaveTitle('Catglish — Read English in English')
  // Next writes the origin's root URL without its slash.
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/?$/
  )
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    /^Catglish keeps you reading English/
  )
  await expectLandingAlternates(page)

  await page.goto('/zh')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  const h1 = page.getByRole('heading', { level: 1 })
  await expect(h1).toHaveText('Read English in English')
  await expect(h1).toHaveAttribute('lang', 'en')
  await expect(page.getByText('用英文读懂英文').first()).toBeVisible()
  await expect(page).toHaveTitle('Catglish — 用英文读懂英文')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /\/zh$/
  )
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    /用英文读懂英文/
  )
  await expectLandingAlternates(page)
})

/** Both hreflang alternates are absolute URLs: the English root and /zh. */
async function expectLandingAlternates(page: Page) {
  await expect(
    page.locator('link[rel="alternate"][hreflang="en"]')
  ).toHaveAttribute('href', /^https?:\/\/[^/]+\/?$/)
  await expect(
    page.locator('link[rel="alternate"][hreflang="zh"]')
  ).toHaveAttribute('href', /^https?:\/\/[^/]+\/zh$/)
}

test('/en redirects to /', async ({ page }) => {
  const response = await page.request.get('/en', { maxRedirects: 0 })
  expect([307, 308]).toContain(response.status())
  expect(new URL(response.headers()['location'], 'http://x').pathname).toBe('/')
})

test('the header switch takes / to /zh and back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: '简体中文' })
    .click()
  await expect(page).toHaveURL(/\/zh$/)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')

  await page
    .getByRole('banner')
    .getByRole('button', { name: 'English' })
    .click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(new URL(page.url()).pathname).toBe('/')
})

test('on /zh the section and pricing links keep /zh, Help does not, and the logo clears the fragment', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/zh')
  const nav = page.getByRole('navigation', { name: '主导航' })
  await expect(nav.getByRole('link', { name: '功能' })).toHaveAttribute(
    'href',
    '/zh#features'
  )
  await expect(nav.getByRole('link', { name: '价格' })).toHaveAttribute(
    'href',
    '/zh/pricing'
  )
  await expect(nav.getByRole('link', { name: '帮助' })).toHaveAttribute(
    'href',
    '/help'
  )
  await expect(
    page.locator('footer').getByRole('link', { name: '隐私政策' })
  ).toHaveAttribute('href', '/zh/privacy')

  await nav.getByRole('link', { name: '功能' }).click()
  await expect(page).toHaveURL(/\/zh#features$/)
  await expectLogoScrollsToTopInPlace(page)
})

test('on /zh at a narrow width the Chinese mobile menu reaches a section, and the logo returns to the top', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/zh')
  await page.getByRole('button', { name: '打开菜单' }).click()
  await page
    .getByRole('navigation', { name: '菜单' })
    .getByRole('link', { name: '功能' })
    .click()
  await expect(page).toHaveURL(/\/zh#features$/)
  await expectLogoScrollsToTopInPlace(page)
})

/**
 * Click the header logo while a fragment is set: it must stay in the same
 * document (no reload), clear the fragment, scroll to the top, and never show
 * the navigation progress bar.
 */
async function expectLogoScrollsToTopInPlace(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0)
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>
    w.__sameDocument = true
    w.__sawProgress = false
    const selector = '[data-testid="navigation-progress"]'
    new MutationObserver(() => {
      if (document.querySelector(selector)) w.__sawProgress = true
    }).observe(document.documentElement, { childList: true, subtree: true })
  })
  await page
    .getByRole('banner')
    .getByRole('link', { name: 'Catglish Beta' })
    .click()
  await expect.poll(() => new URL(page.url()).hash).toBe('')
  expect(new URL(page.url()).pathname).toBe('/zh')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  // Keep observing through the show delay, with time for the bar to render.
  await page.waitForTimeout(NAVIGATION_PROGRESS_SHOW_DELAY_MS * 2)
  const state = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>
    return { same: w.__sameDocument, saw: w.__sawProgress }
  })
  expect(state).toEqual({ same: true, saw: false })
}

for (const path of ['/zh/help', '/en/help']) {
  test(`${path} is not a page`, async ({ page }) => {
    const response = await page.goto(path)
    expect(response!.status()).toBe(404)
  })
}
