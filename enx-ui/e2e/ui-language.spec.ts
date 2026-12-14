import { scaled } from './timeout-scale'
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
})

// Same layout, client navigation: seed the opposite choice after mount, so
// only a visit recorded by the navigation itself can overwrite it, and mark
// the document to prove no full page load happened.
for (const [start, linkName, destination, language, opposite] of [
  ['/privacy', 'Terms of Service', /\/terms$/, 'en', 'zh'],
  ['/zh', '隐私政策', /\/zh\/privacy$/, 'zh', 'en'],
] as const) {
  test(`a client navigation from ${start} overwrites the choice with the new visit`, async ({
    page,
    baseURL,
  }) => {
    await page.goto(start)
    await waitForHydration(page)
    await expect.poll(() => choiceOf(page)).toBe(language)
    await page.evaluate(() => {
      ;(window as unknown as { __kept: boolean }).__kept = true
    })
    await page
      .context()
      .addCookies([{ name: CHOICE, value: opposite, url: baseURL! }])
    expect(await choiceOf(page)).toBe(opposite)
    await page.locator('footer').getByRole('link', { name: linkName }).click()
    await expect(page).toHaveURL(destination)
    expect(
      await page.evaluate(
        () => (window as unknown as { __kept?: boolean }).__kept
      )
    ).toBe(true)
    await expect.poll(() => choiceOf(page)).toBe(language)
  })
}

test('Help, outside the localised layouts, leaves a mismatching choice alone and shows no bar', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await freshPage(browser, 'zh-CN')
  await context.addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
  await page.goto('/help')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await waitForHydration(page)
  await expect(page.locator(BAR)).toHaveCount(0)
  expect(await choiceOf(page)).toBe('zh')
  await context.close()
})

// React attaches its fibre keys to DOM nodes once hydration has reached them.
async function waitForHydration(page: Page) {
  await page.waitForFunction(() =>
    Array.from(document.body.querySelectorAll('*')).some((el) =>
      Object.keys(el).some((k) => k.startsWith('__reactFiber$'))
    )
  )
}

// Fibre keys only show that hydration started. The bar records the visit in
// the same effect pass that decides on the prompt, so drop the choice cookie,
// navigate, and wait for it to be written again; then let React commit the state the
// effects set (two frames) before a test asserts the bar's absence.
async function waitForBarEvaluated(
  page: Page,
  navigate: () => Promise<unknown>
) {
  await page.context().clearCookies({ name: CHOICE })
  await navigate()
  await expect.poll(() => choiceOf(page)).toBeDefined()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
}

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

// Every localised URL, with the first preference that mismatches it, and the
// URL the bar must lead to.
const BAR_CASES = LOCALISED_URLS.map((url) => {
  const zh = url.startsWith('/zh')
  return {
    url,
    locale: zh ? 'en-US' : 'zh-CN',
    text: zh ? BAR_EN : BAR_ZH,
    destination: zh
      ? url.replace(/^\/zh/, '') || '/'
      : `/zh${url === '/' ? '' : url}`,
    destLang: zh ? 'en' : 'zh',
  }
})

for (const c of BAR_CASES) {
  test(`${c.url} with first preference ${c.locale}: markup absent from the server HTML, offers ${c.destination}, follow records ${c.destLang}, a mismatching revisit stays quiet`, async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await freshPage(browser, c.locale)
    // The prompt texts travel in the page payload as props; the bar's own
    // markup is not rendered on the server.
    const served = await context.request.get(c.url, {
      headers: { 'accept-language': c.locale },
    })
    expect(served.ok()).toBe(true)
    expect(await served.text()).not.toContain('data-testid="ui-language-bar"')

    // An existing choice cookie does not change the first appearance.
    await context.addCookies([
      { name: CHOICE, value: c.destLang, url: baseURL! },
    ])
    await page.goto(c.url)
    const link = page.getByRole('link', { name: c.text })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute(
      'lang',
      c.destLang === 'zh' ? 'zh-Hans' : 'en'
    )
    await link.click()
    await expect.poll(() => new URL(page.url()).pathname).toBe(c.destination)
    await expect.poll(() => choiceOf(page)).toBe(c.destLang)
    await expect(page.locator('html')).toHaveAttribute(
      'lang',
      c.destLang === 'zh' ? 'zh' : 'en'
    )

    // Once only: reload the destination, then revisit a page whose language
    // still mismatches the preference. Neither shows the bar.
    await waitForBarEvaluated(page, () => page.reload())
    await expect(page.locator(BAR)).toHaveCount(0)
    await waitForBarEvaluated(page, () => page.goto(c.url))
    await expect(page.locator(BAR)).toHaveCount(0)
    await waitForBarEvaluated(page, () => page.reload())
    await expect(page.locator(BAR)).toHaveCount(0)
    await context.close()
  })
}

test('accepting the bar on /sign-in re-renders the form in Chinese at the same URL and records the choice', async ({
  browser,
}) => {
  const { context, page } = await freshPage(browser, 'zh-CN')
  await page.goto('/sign-in?redirect_url=%2Freader')
  await waitForHydration(page)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(await choiceOf(page)).toBeUndefined()
  await page.getByRole('button', { name: BAR_ZH }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await expect(page.locator('.cl-signIn-root').first()).toContainText(
    /继续|登录/,
    { timeout: scaled(15000) }
  )
  await expect.poll(() => choiceOf(page)).toBe('zh')
  await expect(page.locator(BAR)).toHaveCount(0)
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
    '/sign-in?redirect_url=%2Freader'
  )
  // The marker is shared: a public page no longer offers it.
  await waitForBarEvaluated(page, () => page.goto('/privacy'))
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

test('accepting the bar on a Chinese /sign-up re-renders the form in English', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await freshPage(browser, 'en-US')
  await context.addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
  await page.goto('/sign-up')
  await waitForHydration(page)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await page.getByRole('button', { name: BAR_EN }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('.cl-signUp-root').first()).toContainText(
    /Continue|Sign up/,
    { timeout: scaled(15000) }
  )
  await expect.poll(() => choiceOf(page)).toBe('en')
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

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
  await waitForBarEvaluated(page, () => page.goto('/privacy'))
  await expect.poll(() => choiceOf(page)).toBe('en')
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
  // /terms is English: the preference (zh-CN) still mismatches, so only the
  // once-only marker keeps the bar away.
  await waitForBarEvaluated(page, () => page.goto('/terms'))
  await expect.poll(() => choiceOf(page)).toBe('en')
  await expect(page.locator(BAR)).toHaveCount(0)
  await waitForBarEvaluated(page, () => page.reload())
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
  await waitForBarEvaluated(page, () => page.goto('/'))
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator(BAR)).toHaveCount(0)
  await context.close()
})

// Hold the script chunks so the server-rendered page is styled and laid out
// before hydration, measure the heading, release hydration, and compare once
// the bar has appeared.
for (const [url, locale, text] of [
  ['/', 'zh-CN', BAR_ZH],
  ['/zh', 'en-US', BAR_EN],
] as const) {
  test(`the bar is a fixed overlay: the ${url} hero does not move when it appears`, async ({
    browser,
  }) => {
    const { context, page } = await freshPage(browser, locale)
    await page.setViewportSize({ width: 1440, height: 900 })
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    // Scripts only: the bundler also serves stylesheets from chunks/, and
    // those must load for the pre-hydration layout to be the styled one.
    await page.route(/\/_next\/static\/chunks\/.*\.js(\?|$)/, async (route) => {
      await released
      await route.continue()
    })
    await page.goto(url, { waitUntil: 'commit' })
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await expect(page.locator(BAR)).toHaveCount(0)
    const before = await heading.boundingBox()
    expect(before).not.toBeNull()
    release()
    await expect(page.getByRole('link', { name: text })).toBeVisible()
    expect(await heading.boundingBox()).toEqual(before)
    await context.close()
  })
}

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

test(
  'the mobile menu switch takes /terms to /zh/terms',
  { tag: '@mobile' },
  async ({ page }) => {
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
  }
)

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

test(
  'on /zh at a narrow width the Chinese mobile menu reaches a section, and the logo returns to the top',
  { tag: '@mobile' },
  async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/zh')
    await page.getByRole('button', { name: '打开菜单' }).click()
    await page
      .getByRole('navigation', { name: '菜单' })
      .getByRole('link', { name: '功能' })
      .click()
    await expect(page).toHaveURL(/\/zh#features$/)
    await expectLogoScrollsToTopInPlace(page)
  }
)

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
  // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts the bar never shows; no event marks "won't".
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
