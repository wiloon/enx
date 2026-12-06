import { expect, test, type Page } from '@playwright/test'

// #1424: the China public review edition (EDITION=cn AUTH_PROVIDER=none
// UI_DEFAULT_LANGUAGE=zh, no Clerk credentials, enx-api unreachable). Served by
// the `chromium-cn` project's own Next server; the request recorder at
// API_BASE_URL sees every server-side call to enx-api.
const SENTINEL = 'http://127.0.0.1:18092/__sentinel'
const ICP = '辽ICP备2026029069号-1'
const OPERATOR = '星钺（大连）科技有限公司'

const DISABLED_PATHS = [
  '/app',
  '/welcome',
  '/sign-in',
  '/sign-in/sso-callback',
  '/sign-up',
  '/join/abc',
  '/invite/abc',
  '/extension/connected',
  '/reader/sample',
  '/help',
  '/help/getting-started',
  '/settings',
  '/billing',
]

const PUBLIC_PATHS = [
  '/',
  '/en',
  '/pricing',
  '/en/pricing',
  '/privacy',
  '/terms',
  '/refund',
  '/data-sources',
]

async function sentinelCount(page: Page): Promise<number> {
  const res = await page.request.get(`${SENTINEL}/requests`)
  return (await res.json()).count
}

// Origins of every request the browser makes while `run` executes.
async function trackOrigins(page: Page, run: () => Promise<void>) {
  const origins = new Set<string>()
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      origins.add(url.origin)
    }
  })
  await run()
  return origins
}

test.beforeEach(async ({ page }) => {
  await page.request.get(`${SENTINEL}/reset`)
})

test.describe('home page', () => {
  test('zh is the unprefixed default and carries the operator footer line', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', /^zh/)
    const footer = page.locator('footer')
    await expect(footer).toContainText(
      `星钺英语阅读 · © ${new Date().getFullYear()} ${OPERATOR} · ${ICP}`
    )
    await expect(footer.getByRole('link', { name: ICP })).toHaveAttribute(
      'href',
      'https://beian.miit.gov.cn/'
    )
    // The public-security record is empty, so no such link or badge.
    await expect(footer.locator('img')).toHaveCount(0)
    await expect(footer.getByRole('link', { name: 'GitHub' })).toBeVisible()
    await expect(footer.locator('a[href*="chromewebstore"]')).toHaveCount(0)
    await expect(footer.locator('a[href^="/help"]')).toHaveCount(0)
  })

  test('en is served under /en with the same footer record', async ({
    page,
  }) => {
    await page.goto('/en')
    await expect(page.locator('html')).toHaveAttribute('lang', /^en/)
    await expect(page.locator('footer')).toContainText(ICP)
  })

  test('shows a non-link extension coming-soon CTA, no store or sign-in links', async ({
    page,
  }) => {
    await page.goto('/')
    const soon = page.getByText('浏览器扩展即将上线')
    await expect(soon.first()).toBeVisible()
    for (const el of await soon.all()) {
      await expect(el.locator('xpath=ancestor-or-self::a')).toHaveCount(0)
    }
    await expect(page.locator('a[href*="chromewebstore"]')).toHaveCount(0)
    await expect(page.locator('a[href^="/app"]')).toHaveCount(0)
    await expect(page.locator('a[href*="sign-in"]')).toHaveCount(0)
    await expect(page.locator('a[href*="sign-up"]')).toHaveCount(0)
    await expect(page.locator('a[href*="reader/sample"]')).toHaveCount(0)
  })

  test('shows the same-origin poster and no video', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('video')).toHaveCount(0)
    const poster = page.locator('img[src="/landing/demo-poster.svg"]')
    await expect(poster).toBeVisible()
    await expect
      .poll(() => poster.evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBeGreaterThan(0)
  })

  test('every browser request stays on the page origin, and enx-api is untouched', async ({
    page,
  }) => {
    const origins = await trackOrigins(page, async () => {
      for (const path of ['/', '/en', '/pricing']) {
        await page.goto(path, { waitUntil: 'networkidle' })
      }
    })
    expect([...origins]).toEqual(['http://localhost:3002'])
    expect(await sentinelCount(page)).toBe(0)
  })
})

test.describe('pricing page', () => {
  test('lists the RMB top-up tiers and the purchase-opening-soon note', async ({
    page,
  }) => {
    await page.goto('/pricing')
    const main = page.getByRole('main')
    for (const text of ['¥15', '¥35', '¥68', '300', '750', '1,500']) {
      await expect(main).toContainText(text)
    }
    await expect(page.getByRole('status')).toContainText('即将开放购买')
    await expect(main).not.toContainText(/\$|免费|试用|订阅|subscription/i)
    await expect(main.getByRole('button')).toHaveCount(0)
    expect(await sentinelCount(page)).toBe(0)
  })

  test('english pricing renders the same tiers', async ({ page }) => {
    await page.goto('/en/pricing')
    await expect(page.getByRole('main')).toContainText('¥68')
    await expect(page.getByRole('status')).toContainText(
      'Purchase opening soon'
    )
  })
})

test.describe('disabled routes', () => {
  for (const path of DISABLED_PATHS) {
    test(`${path} redirects to the home page`, async ({ page }) => {
      const res = await page.goto(path)
      expect(new URL(page.url()).pathname).toBe('/')
      expect(res?.ok()).toBe(true)
      await expect(page.locator('footer')).toContainText(ICP)
    })
  }
})

test.describe('public pages and metadata', () => {
  for (const path of PUBLIC_PATHS) {
    test(`${path} is served without enx-api`, async ({ page }) => {
      const res = await page.goto(path)
      expect(res?.status()).toBe(200)
      expect(new URL(page.url()).pathname).toBe(path)
      expect(await sentinelCount(page)).toBe(0)
    })
  }

  test('sitemap omits redirected and help pages', async ({ request }) => {
    const body = await (await request.get('/sitemap.xml')).text()
    expect(body).toContain('/pricing')
    expect(body).not.toMatch(/\/help|\/app|\/sign-/)
  })

  test('robots.txt is served', async ({ request }) => {
    const res = await request.get('/robots.txt')
    expect(res.status()).toBe(200)
    expect(await res.text()).toMatch(/sitemap/i)
  })
})
