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

async function choiceOf(page: Page) {
  return (await page.context().cookies()).find((c) => c.name === CHOICE)?.value
}

const LOCALISED_URLS = [
  '/',
  '/zh',
  ...['pricing', 'privacy', 'terms', 'refund', 'data-sources'].flatMap((p) => [
    `/${p}`,
    `/zh/${p}`,
  ]),
]

for (const url of LOCALISED_URLS) {
  test(`opening ${url} records its language, overwriting an earlier choice`, async ({
    page,
    baseURL,
  }) => {
    const language = url.startsWith('/zh') ? 'zh' : 'en'
    const earlier = language === 'zh' ? 'en' : 'zh'
    await page
      .context()
      .addCookies([{ name: CHOICE, value: earlier, url: baseURL! }])
    await page.goto(url)
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await expect.poll(() => choiceOf(page)).toBe(language)
    expect(await cookieNames(page)).not.toContain('NEXT_LOCALE')
  })
}

test('the choice follows client navigation and survives a visit to Help', async ({
  page,
}) => {
  await page.goto('/zh/privacy')
  await expect.poll(() => choiceOf(page)).toBe('zh')
  await page.goto('/help')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(await choiceOf(page)).toBe('zh')

  await page.goto('/privacy')
  await expect.poll(() => choiceOf(page)).toBe('en')
  // Same layout, client navigation: the footer link to /terms.
  await page
    .locator('footer')
    .getByRole('link', { name: 'Terms of Service' })
    .click()
  await expect(page).toHaveURL(/\/terms$/)
  await page.goto('/zh')
  await expect.poll(() => choiceOf(page)).toBe('zh')
  await page.locator('footer').getByRole('link', { name: '隐私政策' }).click()
  await expect(page).toHaveURL(/\/zh\/privacy$/)
  await expect.poll(() => choiceOf(page)).toBe('zh')
})

// The language bar: each case uses a fresh context, so the once-only marker
// in browser storage starts empty.
const BAR_ZH = '查看中文版'
const BAR_EN = 'View this page in English'
const BAR = '[data-testid="ui-language-bar"]'

async function freshPage(
  browser: import('@playwright/test').Browser,
  locale: string
) {
  const context = await browser.newContext({ locale })
  return { context, page: await context.newPage() }
}

test('the bar is absent from the server HTML', async ({ page }) => {
  const response = await page.request.get('/privacy', {
    headers: { 'accept-language': 'zh-CN' },
  })
  // The prompt texts travel in the page payload as props; the bar itself
  // (its markup) is not rendered on the server.
  expect(await response.text()).not.toContain('data-testid="ui-language-bar"')
})

for (const [url, locale, text, destination, destLang] of [
  ['/privacy', 'zh-CN', BAR_ZH, '/zh/privacy', 'zh'],
  ['/', 'zh-CN', BAR_ZH, '/zh', 'zh'],
  ['/zh/terms', 'en-US', BAR_EN, '/terms', 'en'],
  ['/zh', 'en-US', BAR_EN, '/', 'en'],
] as const) {
  test(`${url} with first preference ${locale} offers ${destination}; following it records ${destLang}`, async ({
    browser,
  }) => {
    const { context, page } = await freshPage(browser, locale)
    await page.goto(url)
    const link = page.getByRole('link', { name: text })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute(
      'lang',
      destLang === 'zh' ? 'zh-Hans' : 'en'
    )
    await link.click()
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe(destination)
    await expect.poll(() => choiceOf(page)).toBe(destLang)
    // Suppressed on the destination and after a reload.
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', destLang)
    await page.waitForTimeout(500)
    await expect(page.locator(BAR)).toHaveCount(0)
    await context.close()
  })
}

test('a matching first preference gets no bar, even with a later one that would qualify', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en-US' })
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'zh-CN'],
    })
  })
  const page = await context.newPage()
  await page.goto('/privacy')
  await expect(page.locator('footer')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

test('closing hides the bar at once, keeps the choice, and suppresses later visits', async ({
  browser,
}) => {
  const { context, page } = await freshPage(browser, 'zh-CN')
  await page.goto('/privacy')
  await expect(page.getByRole('link', { name: BAR_ZH })).toBeVisible()
  await expect.poll(() => choiceOf(page)).toBe('en')
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator(BAR)).toHaveCount(0)
  expect(await choiceOf(page)).toBe('en')
  await page.goto('/zh/terms')
  await expect(page.locator('footer')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

test('ignoring the first bar hides it after client navigation and on later pages', async ({
  browser,
}) => {
  const { context, page } = await freshPage(browser, 'zh-CN')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/privacy')
  await expect(page.getByRole('link', { name: BAR_ZH })).toBeVisible()
  await page
    .locator('footer')
    .getByRole('link', { name: 'Terms of Service' })
    .click()
  await expect(page).toHaveURL(/\/terms$/)
  await expect(page.locator(BAR)).toHaveCount(0)
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await page.waitForTimeout(500)
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

test('the bar is a fixed overlay: the landing hero does not move when it goes', async ({
  browser,
}) => {
  const { context, page } = await freshPage(browser, 'zh-CN')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const heading = page.getByRole('heading', { level: 1 })
  await expect(page.getByRole('link', { name: BAR_ZH })).toBeVisible()
  const withBar = await heading.boundingBox()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.locator(BAR)).toHaveCount(0)
  expect(await heading.boundingBox()).toEqual(withBar)
  await context.close()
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
