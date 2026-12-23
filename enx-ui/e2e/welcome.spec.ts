import { stubReturningUser, stubUnpinnedExtension } from './welcome-fixtures'
import { scaled } from './timeout-scale'
import { test, expect, skipWithoutLogin } from './fixtures'
import { countClerkRequests } from './clerk-requests'
import { applyColourScheme } from './theme'
import { SITE } from '../src/lib/site'

// First-run onboarding (ADR-047). /welcome must work signed out: a user who
// installs from the Chrome Web Store usually has no account yet.

test.describe('/welcome (signed out)', () => {
  test('shows a visitor without the extension the steps beside the install walkthrough', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/welcome')
    const heading = page.getByRole('heading', {
      name: 'Welcome to Catglish',
      exact: true,
    })
    await expect(heading).toBeVisible()

    const brand = page.getByRole('banner')
    await expect(brand.getByTestId('logo-mark')).toBeVisible()
    await expect(brand).toContainText('Catglish')
    await expect(brand.getByRole('link')).toHaveAttribute('href', '/')
    const brandBox = (await brand.getByTestId('logo-mark').boundingBox())!
    const headingBox = (await heading.boundingBox())!
    expect(brandBox.y + brandBox.height).toBeLessThanOrEqual(headingBox.y)
    expect(brandBox.x).toBeLessThanOrEqual(headingBox.x)

    // #1101: no extension, so the right column shows how to install.
    const walkthrough = page.getByRole('region', { name: 'How to install' })
    await expect(walkthrough).toBeVisible()
    const slide = walkthrough.getByRole('img')
    const slides = [
      ['/onboarding/install-store-listing.svg', /Add to Chrome/],
      ['/onboarding/install-proceed-with-caution.svg', /Continue to install/],
      ['/onboarding/install-add-extension.svg', /Add extension/],
      ['/onboarding/word-lookup.svg', /click a word/],
    ] as const
    for (const [i, [src, name]] of slides.entries()) {
      await walkthrough
        .getByRole('button', { name: `Show slide ${i + 1}` })
        .click()
      await expect(slide).toHaveAttribute('src', src)
      await expect(slide).toHaveAccessibleName(name)
      // `complete` too: until the new src loads, Chromium still reports the
      // previous slide's naturalWidth.
      await expect
        .poll(() =>
          slide.evaluate((el) => {
            const img = el as HTMLImageElement
            return img.complete && img.naturalWidth > 0
          })
        )
        .toBe(true)
    }
    const caption = walkthrough.getByText(
      'Click any word while you read — see its meaning in context.'
    )
    await expect(caption).toBeVisible()
    const guideBox = (await heading.locator('..').boundingBox())!
    const imageBox = (await slide.boundingBox())!
    expect(imageBox.x).toBeGreaterThan(guideBox.x + guideBox.width)
    expect(imageBox.y).toBeLessThan(guideBox.y + guideBox.height)

    const skip = page.getByRole('button', { name: 'Skip setup', exact: true })
    await expect(skip).toHaveCSS('text-decoration-line', 'underline')
    const muted = await caption.evaluate((el) => getComputedStyle(el).color)
    await expect(skip).toHaveCSS('color', muted)
    await expect(
      page.getByText('You can finish it later from your dashboard.')
    ).toHaveCount(0)

    const steps = page.locator('ol > li')
    await expect(steps).toHaveCount(5)
    await expect(steps.locator('p').first()).toHaveText(
      'Add Catglish to Chrome'
    )
    await expect(
      page.getByRole('link', { name: 'Add to Chrome' })
    ).toBeVisible()
    // ADR-107: a confirmed visitor reaches both account actions early.
    await expect(
      page.getByRole('link', { name: 'Create free account', exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Sign in', exact: true })
    ).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Sample article' })
    ).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
    ).toHaveCount(0)
    await expect(page).toHaveURL(/\/welcome$/)
    for (const colorScheme of ['light', 'dark'] as const) {
      await applyColourScheme(page, colorScheme)
      // One shot per new install slide, so each is checked by eye.
      for (const n of [1, 2, 3]) {
        await walkthrough
          .getByRole('button', { name: `Show slide ${n}` })
          .click()
        await expect(slide).toHaveAttribute('src', slides[n - 1][0])
        await expect
          .poll(() => slide.evaluate((el) => (el as HTMLImageElement).complete))
          .toBe(true)
        await page.screenshot({
          path: `test-results/welcome-signed-out-walkthrough-${n}-${colorScheme}.png`,
          animations: 'disabled',
        })
      }
    }

    await skip.click()
    await expect(page).toHaveURL(/\/$/)
  })

  for (const returning of [true, false]) {
    test(`shows account actions for a ${returning ? 'returning' : 'new'} browser`, async ({
      page,
    }) => {
      await stubUnpinnedExtension(page, true, returning)
      await page.goto('/welcome')
      const current = page.locator('ol > li[aria-current="step"]')
      await expect(current.locator('p').first()).toHaveText(
        returning ? 'Sign in' : 'Turn on Catglish'
      )
      const signIn = page.getByRole('link', { name: 'Sign in', exact: true })
      const create = page.getByRole('link', {
        name: 'Create free account',
        exact: true,
      })
      await expect(signIn).toHaveAttribute(
        'href',
        '/sign-in?redirect_url=%2Fwelcome'
      )
      await expect(create).toHaveAttribute(
        'href',
        '/sign-up?redirect_url=%2Fwelcome'
      )
      if (returning) await expect(signIn).toHaveClass(/bg-brand/)
      else await expect(signIn).not.toHaveClass(/bg-brand/)
      await expect(create).not.toHaveClass(/bg-brand/)
    })
  }

  test('lets a pinned installer try a lookup on the sample article before the account step', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await stubUnpinnedExtension(page, true)
    await page.goto('/welcome?src=install')

    const current = page.locator('[aria-current="step"]')
    await expect(current.locator('p').first()).toHaveText('Turn on Catglish')
    await expect(
      page.getByRole('region', { name: 'Sample article' })
    ).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'How to install' })
    ).toHaveCount(0)
    await expect(
      page.getByRole('img', {
        name: 'An English article: click a word and Catglish shows its meaning in a small card',
      })
    ).toHaveCount(0)
    const titles = page.locator('ol > li > div > p:first-child')
    await expect(titles).toHaveText([
      'Catglish extension installed',
      'Pin the Catglish icon',
      'Turn on Catglish',
      'Click any word in the article',
      'Create your free account',
    ])

    const account = page.locator('ol > li').nth(4)
    const create = account.getByRole('link', {
      name: 'Create free account',
      exact: true,
    })
    const signInLink = account.getByRole('link', {
      name: 'Sign in',
      exact: true,
    })
    const returnTo = encodeURIComponent('/welcome?src=install')
    await expect(create).toHaveAttribute(
      'href',
      `/sign-up?redirect_url=${returnTo}`
    )
    await expect(signInLink).toHaveAttribute(
      'href',
      `/sign-in?redirect_url=${returnTo}`
    )
    // Stub API returns trial terms (#1238); amount and length from config.
    await expect(
      account.getByText('100 free AI credits included, valid for 30 days.')
    ).toBeVisible()
    await expect(
      account.getByText('Free AI credits included to get you started.')
    ).toHaveCount(0)
    const outlineBorder = await create.evaluate(
      (el) => getComputedStyle(el).borderTopWidth
    )
    // Secondary style: a visible outline border before the try step is done.
    expect(parseFloat(outlineBorder)).toBeGreaterThan(0)
    // The resolved --brand colour, as the computed background will report it.
    const brandBg = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.backgroundColor = 'var(--brand)'
      document.body.appendChild(probe)
      const colour = getComputedStyle(probe).backgroundColor
      probe.remove()
      return colour
    })

    // The extension marks the page after a successful lookup (#1187).
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-enx-learning', 'on')
      document.documentElement.setAttribute('data-enx-looked-up', '1')
    })
    await expect(current.locator('p').first()).toHaveText(
      'Create your free account'
    )
    await expect(current.getByRole('link')).toHaveCount(2)
    // The colour transition settles, so retry until the brand background.
    await expect(create).toHaveCSS('background-color', brandBg)
    // Learning mode off again: both try items stay ticked.
    await page.evaluate(() =>
      document.documentElement.removeAttribute('data-enx-learning')
    )
    await expect(current.locator('p').first()).toHaveText(
      'Create your free account'
    )
    await expect(account.getByLabel('Current step')).toBeVisible()
  })
})

// Drop the saved pin skip, so a Skip lives only in the page's memory: a
// step state that survives is carried by the page, not read back from storage.
async function keepPinSkipInMemory(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'enx.onboarding.pinSkipped') return
      setItem.call(this, key, value)
    }
  })
}

const SLIDE_SRC = [
  '/onboarding/install-store-listing.svg',
  '/onboarding/install-proceed-with-caution.svg',
  '/onboarding/install-add-extension.svg',
  '/onboarding/word-lookup.svg',
]

// ADR-106: /welcome follows the UI language choice cookie.
test.describe('/welcome in Chinese (signed out)', () => {
  const CHOICE = 'catglish_ui_language'
  const choiceCookie = async (page: import('@playwright/test').Page) =>
    (await page.context().cookies()).find((c) => c.name === CHOICE)?.value

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
  })

  test('renders the install setup in Chinese for a visitor whose choice is zh, without touching the cookie', async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
    await page.goto('/welcome?src=install')

    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(
      page.getByRole('heading', { name: '欢迎使用 Catglish', exact: true })
    ).toBeVisible()
    const walkthrough = page.getByRole('region', { name: '安装方法' })
    await expect(walkthrough).toBeVisible()
    await expect(
      page.getByRole('link', { name: /Add to Chrome（添加到 Chrome）/ })
    ).toBeVisible()
    await expect(page).toHaveURL(/\/welcome\?src=install$/)
    expect(await choiceCookie(page)).toBe('zh')
    for (const colorScheme of ['light', 'dark'] as const) {
      await applyColourScheme(page, colorScheme)
      for (const n of [1, 2, 3, 4]) {
        await walkthrough
          .getByRole('button', { name: `显示第 ${n} 张` })
          .click()
        // The slide's own illustration, loaded, before it is photographed.
        const picture = walkthrough.getByRole('img')
        await expect(picture).toHaveAttribute('src', SLIDE_SRC[n - 1])
        await expect
          .poll(() =>
            picture.evaluate(
              (el) =>
                (el as HTMLImageElement).complete &&
                (el as HTMLImageElement).naturalWidth > 0
            )
          )
          .toBe(true)
        await page.screenshot({
          path: `test-results/welcome-zh-walkthrough-${n}-${colorScheme}.png`,
          animations: 'disabled',
        })
      }
    }
  })

  test('runs through a successful lookup to the Chinese account step', async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
    await stubUnpinnedExtension(page, true)
    await page.goto('/welcome?src=install')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-enx-learning', 'on')
      document.documentElement.setAttribute('data-enx-looked-up', '1')
    })
    const account = page.locator('ol > li').nth(4)
    const returnTo = encodeURIComponent('/welcome?src=install')
    await expect(account.locator('p').first()).toHaveText('创建免费账号')
    await expect(account.getByLabel('当前步骤')).toBeVisible()
    await expect(
      account.getByRole('link', { name: '创建免费账号', exact: true })
    ).toHaveAttribute('href', `/sign-up?redirect_url=${returnTo}`)
    await expect(
      account.getByRole('link', { name: '登录', exact: true })
    ).toHaveAttribute('href', `/sign-in?redirect_url=${returnTo}`)
    // The earlier steps read as done, in Chinese.
    await expect(page.getByLabel('已完成')).not.toHaveCount(0)
  })

  test('renders English with no choice and never sets the cookie', async ({
    page,
  }) => {
    await page.goto('/welcome')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(
      page.getByRole('heading', { name: 'Welcome to Catglish', exact: true })
    ).toBeVisible()
    expect(await choiceCookie(page)).toBeUndefined()
    // Global deployment, en-US browser: nothing to offer.
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('ui-language-bar')).toHaveCount(0)
  })

  test('the header switch changes language in place and keeps the step state', async ({
    page,
  }) => {
    await stubUnpinnedExtension(page)
    await keepPinSkipInMemory(page)
    await page.goto('/welcome')
    await page.getByRole('button', { name: 'Skip', exact: true }).click()
    await expect(page.locator('[aria-current="step"] p').first()).toHaveText(
      'Turn on Catglish'
    )

    await page
      .getByRole('banner')
      .getByRole('button', { name: /简体中文/ })
      .click()

    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page).toHaveURL(/\/welcome$/)
    await expect(page.locator('[aria-current="step"] p').first()).toHaveText(
      '开启 Catglish'
    )
    await expect(
      page
        .getByRole('listitem')
        .filter({ hasText: '固定 Catglish 图标' })
        .getByLabel('已跳过')
    ).toBeVisible()
    expect(await choiceCookie(page)).toBe('zh')
    await page.screenshot({
      path: 'test-results/welcome-zh-enable-desktop.png',
      animations: 'disabled',
    })
  })

  test('offers Chinese once to a zh-CN browser, and accepting writes the choice', async ({
    browser,
    baseURL,
    clerkRequests,
  }) => {
    const context = await browser.newContext({
      baseURL,
      locale: 'zh-CN',
      viewport: { width: 1280, height: 900 },
    })
    countClerkRequests(context, clerkRequests)
    const page = await context.newPage()
    await stubUnpinnedExtension(page)
    await keepPinSkipInMemory(page)
    await page.goto('/welcome')
    await page.getByRole('button', { name: 'Skip', exact: true }).click()
    const offer = page.getByRole('button', { name: '查看中文版' })
    await expect(offer).toBeVisible()
    expect(await choiceCookie(page)).toBeUndefined()
    await offer.click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.getByTestId('ui-language-bar')).toHaveCount(0)
    expect(await choiceCookie(page)).toBe('zh')
    // The in-place refresh kept the skipped pin step held in memory.
    await expect(
      page
        .getByRole('listitem')
        .filter({ hasText: '固定 Catglish 图标' })
        .getByLabel('已跳过')
    ).toBeVisible()
    // A later visit that still qualifies (no choice, English rendering for a
    // zh-CN browser) finds the once-only marker and stays quiet.
    await context.clearCookies()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(
      page.getByRole('heading', { name: 'Welcome to Catglish', exact: true })
    ).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('ui-language-bar')).toHaveCount(0)
    await context.close()
  })

  test('help → welcome → offline help keeps the choice across the layout boundary', async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([{ name: CHOICE, value: 'zh', url: baseURL! }])
    // No extension answers, so the install step (with its offline link) shows.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'chrome', {
        configurable: true,
        value: {
          runtime: {
            sendMessage: (
              _id: string,
              _message: unknown,
              callback: (response: unknown) => void
            ) => callback(undefined),
          },
        },
      })
    })
    await page.goto('/help/install')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.locator('a[href="/welcome"]').first().click()
    await expect(page).toHaveURL(/\/welcome$/)
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.getByRole('region', { name: '安装方法' })).toBeVisible()
    // The offline help opens in a new tab: a fresh English document.
    const popup = page.waitForEvent('popup')
    await page.locator('a[href="/help/install/offline"]').first().click()
    const offline = await popup
    await expect(offline).toHaveURL(/\/help\/install\/offline$/)
    await expect(offline.locator('html')).toHaveAttribute('lang', 'en')
    // The header and footer stay English (their only Chinese is the language
    // switch's "简体中文" and the footer's "中文条款" link).
    await expect(offline.getByRole('banner')).toContainText('How it works')
    await expect(offline.getByRole('contentinfo')).toContainText(
      'AI-assisted English reading in your browser.'
    )
  })
})

test.describe('/welcome (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  for (const finished of [false, true]) {
    for (const locale of ['en', 'zh'] as const) {
      for (const bound of [true, false]) {
        test(`reading instructions: ${finished ? 'finished' : 'enable'}, ${locale}, ${bound ? 'bound' : 'unbound'}`, async ({
          page,
          signedIn,
          baseURL,
        }) => {
          void signedIn
          await page.setViewportSize({ width: 1280, height: 900 })
          await page
            .context()
            .addCookies([
              { name: 'catglish_ui_language', value: locale, url: baseURL! },
            ])
          await stubReturningUser(page, finished)
          const key = locale === 'en' ? 'Alt+X' : 'Command+Shift+C'
          await stubUnpinnedExtension(
            page,
            true,
            undefined,
            bound ? { bound: true, key } : { bound: false }
          )
          await page.goto('/welcome?src=install')
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          const region = finished
            ? page
                .getByRole('heading', {
                  name: locale === 'en' ? "You're all set" : '一切就绪',
                })
                .locator('..')
            : page.locator('[aria-current="step"]')
          const instruction = region.locator('p').filter({
            hasText:
              locale === 'en' ? 'icon in your toolbar' : '点击工具栏中的',
          })
          const chip = instruction.getByText('Read with Catglish', {
            exact: true,
          })
          const hint = region.getByText(
            locale === 'en' ? `Or press ${key}` : `或按 ${key}`,
            { exact: true }
          )
          const following = finished
            ? region.getByRole('heading', {
                name: locale === 'en' ? 'Something to read' : '推荐阅读',
              })
            : region.getByRole('img', { name: /Read with Catglish/ })
          await expect(chip).toBeVisible()
          await expect(following).toBeVisible()
          if (bound) await expect(hint).toBeVisible()
          else await expect(region.getByText(/^(Or press|或按)/)).toHaveCount(0)

          const instructionBox = (await instruction.boundingBox())!
          const followingBox = (await following.boundingBox())!
          // The instructions wrap across lines without clipping the inline chip.
          const wrapping = await instruction.evaluate((el) => {
            const range = document.createRange()
            range.selectNodeContents(el)
            const bounds = el.getBoundingClientRect()
            return {
              multiline:
                bounds.height > parseFloat(getComputedStyle(el).lineHeight),
              contained: Array.from(range.getClientRects()).every(
                (rect) =>
                  rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
              ),
            }
          })
          expect(wrapping).toEqual({ multiline: true, contained: true })

          let groupBottom = instructionBox.y + instructionBox.height
          if (bound) {
            const hintBox = (await hint.boundingBox())!
            const gap = hintBox.y - groupBottom
            expect(gap).toBeGreaterThanOrEqual(4)
            expect(gap).toBeLessThanOrEqual(8)
            groupBottom = hintBox.y + hintBox.height
            await expect(hint).toHaveCSS('font-size', '12px')
            await expect(hint).toHaveCSS(
              'color',
              await region.evaluate((el) => {
                const probe = document.createElement('span')
                probe.className = 'text-muted-foreground'
                el.appendChild(probe)
                const color = getComputedStyle(probe).color
                probe.remove()
                return color
              })
            )
          }
          expect(followingBox.y - groupBottom).toBeCloseTo(
            finished ? 24 : 12,
            0
          )
        })
      }
    }
  }

  test('Check setup opens a Chinese /welcome when the choice is zh', async ({
    page,
    signedIn,
    baseURL,
  }) => {
    void signedIn
    await page
      .context()
      .addCookies([
        { name: 'catglish_ui_language', value: 'zh', url: baseURL! },
      ])
    await stubReturningUser(page)
    await stubUnpinnedExtension(page, true)
    await page.goto('/app')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await page.getByRole('link', { name: 'Check setup', exact: true }).click()
    await expect(page).toHaveURL(/\/welcome$/)
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    // The live setup status and the recommendations, in Chinese.
    await expect(
      page.getByRole('heading', { name: '欢迎使用 Catglish', exact: true })
    ).toBeVisible()
    await expect(page.locator('ol > li').getByLabel('已完成')).toHaveCount(3)
    await expect(page.getByText('软件工程文章')).toBeVisible()
    await expect(page.getByText('Software engineering articles')).toHaveCount(0)
  })

  test('finishes with a primary dashboard exit after the recommended sites', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await stubReturningUser(page)
    await stubUnpinnedExtension(page, true)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/welcome')
    const heading = page.getByRole('heading', {
      name: "You're all set",
      exact: true,
    })
    await expect(heading).toBeVisible()
    const status = page.locator('ol > li')
    await expect(status).toHaveText([
      'Catglish extension installed',
      'Catglish icon pinned',
      'Signed in',
    ])
    await expect(status.getByLabel('Done')).toHaveCount(3)
    const dashboard = page.getByRole('link', {
      name: 'Go to your dashboard',
      exact: true,
    })
    await expect(dashboard).toHaveAttribute('href', '/app')
    await expect(dashboard.locator('svg')).toHaveAttribute(
      'aria-hidden',
      'true'
    )
    const sites = page.getByRole('link', { name: /\(opens in a new tab\)$/ })
    await expect(sites).toHaveCount(6)
    for (const link of await sites.all()) {
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      await expect(link.locator('svg')).toBeVisible()
    }
    for (const colorScheme of ['light', 'dark'] as const) {
      await applyColourScheme(page, colorScheme)
      await expect(dashboard).toBeInViewport()
      const buttonBox = await dashboard.boundingBox()
      const sitesBox = await sites.last().boundingBox()
      expect(buttonBox!.y).toBeGreaterThan(sitesBox!.y + sitesBox!.height)
      const brand = await heading
        .locator('svg')
        .evaluate((el) => getComputedStyle(el).color)
      await expect(dashboard).toHaveCSS('background-color', brand)
      const background = await dashboard.evaluate(
        (el) => getComputedStyle(el).backgroundColor
      )
      expect(background).not.toBe(
        await dashboard.evaluate((el) => getComputedStyle(el).color)
      )
      await page.screenshot({
        path: `test-results/welcome-finished-${colorScheme}.png`,
        animations: 'disabled',
      })
    }
    await dashboard.click()
    await expect(page).toHaveURL(/\/app$/)
    await expect(
      page.getByRole('heading', { name: 'Today', exact: true })
    ).toBeVisible()
  })

  for (const entry of ['check-setup', 'install'] as const) {
    test(`${entry} shows the live extension status and stays on Welcome until dashboard exit`, async ({
      page,
      signedIn,
    }) => {
      void signedIn
      await stubReturningUser(page)
      // A disabled extension does not answer; the test flips it on later. The
      // flag lives in sessionStorage so it survives a full reload, which re-runs
      // this script on a fresh window.
      await page.addInitScript(() => {
        const w = window as unknown as { enxEnabled?: boolean }
        Object.defineProperty(w, 'enxEnabled', {
          configurable: true,
          get: () => sessionStorage.getItem('enxEnabled') === 'true',
          set: (on: boolean) =>
            sessionStorage.setItem('enxEnabled', String(on)),
        })
        Object.defineProperty(window, 'chrome', {
          configurable: true,
          value: {
            runtime: {
              sendMessage: (
                _id: string,
                _message: unknown,
                callback: (response: unknown) => void
              ) =>
                callback(
                  w.enxEnabled ? { ok: true, isOnToolbar: true } : undefined
                ),
            },
          },
        })
      })
      await page.setViewportSize({ width: 1280, height: 900 })
      const welcomeUrl =
        entry === 'install' ? '/welcome?src=install' : '/welcome'
      if (entry === 'check-setup') {
        await page.goto('/app', { waitUntil: 'domcontentloaded' })
        await page
          .getByRole('link', { name: 'Check setup', exact: true })
          .click()
      } else {
        await page.goto(welcomeUrl, { waitUntil: 'domcontentloaded' })
      }
      await expect(page).toHaveURL(welcomeUrl)
      const heading = page.getByRole('heading', {
        name: "You're all set",
        exact: true,
      })
      await expect(heading).toBeVisible()

      const current = page.locator('[aria-current="step"]')
      await expect(current.locator('p').first()).toHaveText(
        'Add Catglish to Chrome'
      )
      await expect(
        current.getByRole('link', { name: 'Add to Chrome', exact: true })
      ).toHaveAttribute('href', SITE.chromeWebStoreUrl)
      await expect(
        current.getByRole('link', { name: 'Install manually from a ZIP file' })
      ).toBeVisible()
      const currentBox = (await current.boundingBox())!
      const headingBox = (await heading.boundingBox())!
      expect(currentBox.y + currentBox.height).toBeLessThanOrEqual(headingBox.y)
      for (const colorScheme of ['light', 'dark'] as const) {
        await applyColourScheme(page, colorScheme)
        await page.screenshot({
          path: `test-results/welcome-${entry}-missing-${colorScheme}.png`,
          animations: 'disabled',
        })
      }

      await page.evaluate(() => {
        ;(window as unknown as { enxEnabled?: boolean }).enxEnabled = true
      })
      const status = page.locator('ol > li')
      await expect(status.getByLabel('Done')).toHaveCount(3)
      await expect(status).toHaveText([
        'Catglish extension installed',
        'Catglish icon pinned',
        'Signed in',
      ])
      await expect(current).toHaveCount(0)
      for (const colorScheme of ['light', 'dark'] as const) {
        await applyColourScheme(page, colorScheme)
        await page.screenshot({
          path: `test-results/welcome-${entry}-ok-${colorScheme}.png`,
          animations: 'disabled',
        })
      }

      // A full reload (for example a dev-server recompile) re-runs the init
      // script; the enabled fake must survive it and the rows stay ticked.
      // The UI assertions wait for setup readiness while subresources load.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(heading).toBeVisible()
      await expect(status.getByLabel('Done')).toHaveCount(3)
      await expect(current).toHaveCount(0)
      await expect(page).toHaveURL(welcomeUrl)
      await page.getByRole('link', { name: 'Go to your dashboard' }).click()
      await expect(page).toHaveURL(/\/app$/)
    })
  }

  // A new user: never finished onboarding, no lookups yet.
  async function openWelcomeAsNewUser(page: import('@playwright/test').Page) {
    await page.route('**/api/me/preferences', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          onboardingCompleted: {
            value: null,
            effective: false,
            editable: true,
          },
        }),
      })
    )
    await page.route('**/api/stats/overview**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ vocab: { total: 0, mastered: 0 } }),
      })
    )

    await stubUnpinnedExtension(page)
    await page.goto('/welcome')
  }

  test('ticks the sign-in step', async ({ page, signedIn }) => {
    void signedIn
    await openWelcomeAsNewUser(page)

    const signIn = page.getByRole('listitem').filter({ hasText: 'Sign in' })
    await expect(signIn.getByLabel('Done')).toBeVisible()
    const article = page.getByRole('region', { name: 'Sample article' })
    await expect(article).toBeVisible()
    await expect(
      article.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
    ).toBeVisible()
    await expect(
      page.getByRole('img', { name: /Chrome toolbar/ })
    ).toBeVisible()
    await expect(
      page.getByRole('img', { name: /click a word and Catglish shows/ })
    ).toHaveCount(0)
    await expect(
      page.getByRole('banner').getByTestId('logo-mark')
    ).toBeVisible()
    await expect(page.getByRole('banner').getByRole('link')).toHaveAttribute(
      'href',
      '/'
    )
    await expect(
      page.getByText('You can finish it later from your dashboard.')
    ).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 900 })
    const guide = page
      .getByRole('heading', { name: 'Welcome to Catglish', exact: true })
      .locator('..')
    const left = await guide.boundingBox()
    const right = await article.boundingBox()
    expect(left).not.toBeNull()
    expect(right).not.toBeNull()
    expect(right!.x).toBeGreaterThan(left!.x + left!.width)
    for (const colorScheme of ['light', 'dark'] as const) {
      await applyColourScheme(page, colorScheme)
      await page.screenshot({
        path: `test-results/welcome-signed-in-desktop-${colorScheme}.png`,
        animations: 'disabled',
      })
    }
  })

  test(
    'fits the signed-in welcome page on a phone',
    { tag: '@mobile' },
    async ({ page, signedIn }) => {
      void signedIn
      await openWelcomeAsNewUser(page)
      await expect(
        page.getByRole('region', { name: 'Sample article' })
      ).toBeVisible()
      await page.setViewportSize({ width: 375, height: 812 })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      ).toBe(true)
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({
        path: 'test-results/welcome-signed-in-375.png',
        animations: 'disabled',
      })
    }
  )

  // Widths below 768px carry @mobile (paused, see #1913).
  for (const { widths, tag, suffix } of [
    { widths: [1280, 768], tag: [], suffix: '' },
    { widths: [767, 375], tag: '@mobile', suffix: ' on a phone' },
  ]) {
    test(
      `points the current lookup hint at the article across the layout breakpoint${suffix}`,
      { tag },
      async ({ page, signedIn }) => {
        void signedIn
        await page.route('**/api/me/preferences', (route) =>
          route.fulfill({
            json: {
              onboardingCompleted: {
                value: null,
                effective: false,
                editable: true,
              },
            },
          })
        )
        await page.route('**/api/stats/overview**', (route) =>
          route.fulfill({ json: { vocab: { total: 0, mastered: 0 } } })
        )
        await stubUnpinnedExtension(page, true)
        await page.goto('/welcome')
        const current = page.locator('[aria-current="step"]')
        await expect(current).toContainText('Turn on Catglish')
        await expect(
          current.getByText(
            'Click the Catglish icon in your toolbar, then press the Read with Catglish button.'
          )
        ).toBeVisible()
        await page.evaluate(() =>
          document.documentElement.setAttribute('data-enx-learning', 'on')
        )
        await expect(current).toHaveCount(1)
        await expect(current).toContainText('Click any word in the article')
        const rightHint = current.getByText(
          'Try any word in the article on the right →'
        )
        const belowHint = current.getByText(
          'Try any word in the article below ↓'
        )
        const article = page.getByRole('region', { name: 'Sample article' })
        for (const width of widths) {
          await page.setViewportSize({ width, height: 900 })
          if (width >= 768) {
            await expect(rightHint).toBeVisible()
            await expect(belowHint).toBeHidden()
            const guideBox = await current.boundingBox()
            const articleBox = await article.boundingBox()
            expect(articleBox!.x).toBeGreaterThan(guideBox!.x + guideBox!.width)
          } else {
            await expect(belowHint).toBeVisible()
            await expect(rightHint).toBeHidden()
            const guideBox = await current.boundingBox()
            const articleBox = await article.boundingBox()
            expect(articleBox!.y).toBeGreaterThan(
              guideBox!.y + guideBox!.height
            )
          }
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth
            )
          ).toBe(true)
        }
      }
    )
  }
})

// The extension messaging API is a browser boundary. These checks render the
// real page; extension installation itself is covered by the extension suite.
test('never offers Add to Chrome to an installed extension while Clerk loads slowly', async ({
  page,
}) => {
  // Hold clerk-js past the 2 s status timeout while the extension answers
  // within it, and watch every render for a guessed "not installed".
  let releaseClerk = () => {}
  const clerkHeld = new Promise<void>((resolve) => (releaseClerk = resolve))
  await page.route(
    '**/npm/@clerk/clerk-js@*/dist/clerk.browser.js',
    async (route) => {
      await clerkHeld
      await route.continue()
    }
  )
  await page.addInitScript(() => {
    const seen = window as unknown as { answered: number; sawInstall: boolean }
    seen.answered = 0
    seen.sawInstall = false
    new MutationObserver(() => {
      if (
        [...document.querySelectorAll('a')].some((a) =>
          a.textContent?.includes('Add to Chrome')
        )
      )
        seen.sawInstall = true
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    Object.defineProperty(window, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          sendMessage: (
            _id: string,
            _message: unknown,
            callback: (response: unknown) => void
          ) =>
            setTimeout(() => {
              seen.answered++
              callback({ ok: true, isOnToolbar: false })
            }, 100),
        },
      },
    })
  })
  await page.goto('/welcome', { waitUntil: 'domcontentloaded' })
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { answered: number }).answered)
    )
    .toBeGreaterThan(0)
  const loading = page.getByText('Loading…')
  await expect(loading).toBeVisible()
  // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts Loading… holds while Clerk is held; a duration.
  await page.waitForTimeout(2500)
  await expect(loading).toBeVisible()
  releaseClerk()
  // Releasing the route lets the real Clerk download and initialize.
  await expect(loading).toBeHidden({ timeout: scaled(15_000) })
  await expect(page.getByText('Catglish extension installed')).toBeVisible()
  await expect(page.locator('ol > li').first().getByLabel('Done')).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as unknown as { sawInstall: boolean }).sawInstall
    )
  ).toBe(false)
})

// The checking → installed flow, once at the desktop width and once on a
// phone. Mobile width is paused (#1913): the phone run carries @mobile.
async function checkInstallFlow(
  page: import('@playwright/test').Page,
  narrow: boolean
) {
  const form = narrow ? 'mobile' : 'desktop'
  await page.addInitScript(() => {
    let installed: boolean | undefined
    window.addEventListener('test:extension-status', (event) => {
      installed = (event as CustomEvent<boolean>).detail
    })
    const realSetTimeout = window.setTimeout.bind(window)
    window.setTimeout = ((
      fn: TimerHandler,
      delay?: number,
      ...rest: unknown[]
    ) =>
      realSetTimeout(
        fn,
        installed === undefined && delay === 2000 ? 600_000 : delay,
        ...rest
      )) as typeof window.setTimeout
    Object.defineProperty(window, 'chrome', {
      configurable: true,
      value: {
        runtime: {
          sendMessage: (
            _id: string,
            _message: unknown,
            callback: (response: unknown) => void
          ) => {
            const answer = () =>
              callback({ ok: installed === true, isOnToolbar: false })
            if (installed === undefined) {
              window.addEventListener('test:extension-status', answer, {
                once: true,
              })
            } else answer()
          },
        },
      },
    })
  })
  // The checking state lasts as long as the status request, which a slow
  // Clerk can outlast. The request stays pending until answered because the
  // page's 2s status timeout is pushed out of reach while unanswered.
  await page.goto('/welcome')
  await expect(
    page.getByRole('status', { name: 'Checking extension' })
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add to Chrome' })).toHaveCount(0)
  await page.screenshot({
    animations: 'disabled',
    path: 'test-results/welcome-checking.png',
  })
  // #1101: the empty right column keeps the desktop two-column layout, so
  // the steps do not move when the walkthrough arrives.
  const heading = page.getByRole('heading', {
    name: 'Welcome to Catglish',
    exact: true,
  })
  const checkingBox = (await heading.boundingBox())!
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('test:extension-status', { detail: false })
    )
  )
  const install = page.getByRole('link', { name: 'Add to Chrome' })
  await expect(install).toHaveAttribute('href', SITE.chromeWebStoreUrl)
  await expect(
    page.getByRole('region', { name: 'How to install' })
  ).toBeVisible()
  const answeredBox = (await heading.boundingBox())!
  expect(answeredBox.x).toBe(checkingBox.x)
  expect(answeredBox.y).toBe(checkingBox.y)
  await expect(install).toHaveAttribute('target', '_blank')
  for (const colorScheme of ['light', 'dark'] as const) {
    await applyColourScheme(page, colorScheme)
    if (narrow) await page.setViewportSize({ width: 375, height: 812 })
    await expect(install).toBeInViewport()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true)
    await page.screenshot({
      path: `test-results/welcome-install-${colorScheme}-${form}.png`,
    })
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('test:extension-status', { detail: true })
    )
  )
  await expect(page.getByText('Catglish extension installed')).toBeVisible()
  await expect(page.locator('ol > li')).toHaveCount(5)
  await expect(
    page.getByRole('region', { name: 'Sample article' })
  ).toBeVisible()
  const done = page.locator('ol > li').first()
  await expect(done.getByLabel('Done')).toBeVisible()
  const current = page.locator('ol > li').nth(1)
  await expect(current.getByText('Pin the Catglish icon')).toBeVisible()
  const skipPin = current.getByRole('button', { name: 'Skip', exact: true })
  await expect(skipPin).toBeVisible()
  const styles = await page.locator('ol > li > div > p').evaluateAll((titles) =>
    titles.map((title) => ({
      color: getComputedStyle(title).color,
      weight: getComputedStyle(title).fontWeight,
    }))
  )
  expect(styles[0].color).toBe(styles[2].color)
  expect(styles[1].color).not.toBe(styles[2].color)
  expect(styles[1].weight).toBe('500')
  expect(
    await done.evaluate((el) => getComputedStyle(el).backgroundColor)
  ).toBe('rgba(0, 0, 0, 0)')
  await expect(page.locator('[aria-current="step"]')).toHaveCount(1)
  await expect(install).toHaveCount(0)
  await page.screenshot({
    animations: 'disabled',
    path: 'test-results/welcome-installed-status.png',
  })
  await expect(
    page.getByRole('button', { name: 'Next: finish setup' })
  ).toHaveCount(0)
  await expect(skipPin).toBeInViewport()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  await page.screenshot({
    path: `test-results/welcome-pin-${form}.png`,
    animations: 'disabled',
  })
  await skipPin.click()
  await expect(current.getByLabel('Skipped')).toBeVisible()
  const account = page.locator('ol > li').nth(4)
  const createAccount = account.getByRole('link', {
    name: 'Create free account',
    exact: true,
  })
  const signIn = account.getByRole('link', { name: 'Sign in', exact: true })
  await expect(createAccount).toBeVisible()
  await expect(signIn).toBeVisible()
  await expect(skipPin).toHaveCount(0)
  await createAccount.scrollIntoViewIfNeeded()
  await expect(createAccount).toBeInViewport()
  await page.screenshot({
    animations: 'disabled',
    path: `test-results/welcome-installed-${form}.png`,
  })
  if (narrow) return
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({
    path: 'test-results/welcome-signed-out-desktop.png',
    animations: 'disabled',
  })

  await test.step('Sign in responds to hover, press, and keyboard focus', async () => {
    const underline = await signIn.evaluate(
      (link) => getComputedStyle(link).textDecorationThickness
    )
    await signIn.hover()
    await expect(signIn).not.toHaveCSS('text-decoration-thickness', underline)
    await page.mouse.down()
    await expect(signIn).toHaveCSS('opacity', '0.8')
    await page.mouse.move(0, 0)
    await page.mouse.up()

    await createAccount.focus()
    await page.keyboard.press('Tab')
    await expect(signIn).toBeFocused()
    await expect(signIn).toHaveCSS('outline-style', 'solid')
    await expect(signIn).toHaveCSS('outline-width', '2px')
  })
}

test('shows the checking state until the extension answers, and updates after installing', async ({
  page,
}) => {
  await checkInstallFlow(page, false)
})

test(
  'shows the checking state until the extension answers, and updates after installing, on a phone',
  { tag: '@mobile' },
  async ({ page }) => {
    await checkInstallFlow(page, true)
  }
)

test.describe(
  'post-authentication Home destination',
  { tag: '@signed-in' },
  () => {
    skipWithoutLogin(test)

    for (const completed of [false, true]) {
      test(
        completed
          ? 'keeps skipped setup on Home'
          : 'takes a new user directly to Welcome',
        async ({ page, signedIn }) => {
          void signedIn
          await page.route('**/api/me/preferences', (route) =>
            route.fulfill({
              json: {
                onboardingCompleted: {
                  effective: completed,
                  value: completed,
                  editable: false,
                },
              },
            })
          )
          await page.route('**/api/stats/overview**', (route) =>
            route.fulfill({
              json: { vocab: { total: 0, mastered: 0 } },
            })
          )
          // The destination assertions wait for auth and routing to settle.
          await page.goto('/app', { waitUntil: 'domcontentloaded' })
          if (completed) {
            await expect(
              page.getByRole('heading', { name: 'Try Catglish in 1 minute' })
            ).toBeVisible({ timeout: scaled(15_000) })
            await expect(page).toHaveURL(/\/app$/)
          } else {
            await expect(page).toHaveURL(/\/welcome$/, {
              timeout: scaled(15_000),
            })
            await expect(
              page.getByRole('link', { name: 'Add to Chrome' })
            ).toBeVisible()
            for (const colorScheme of ['light', 'dark'] as const) {
              await applyColourScheme(page, colorScheme)
              await page.setViewportSize({ width: 1280, height: 900 })
              await page.screenshot({
                path: `test-results/welcome-new-user-${colorScheme}.png`,
              })
            }
          }
        }
      )
    }
  }
)
