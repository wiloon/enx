import type { Page } from '@playwright/test'
import { SITE } from '../src/lib/site'
import { test, expect, skipWithoutLogin } from './fixtures'
import { expectNoPageOverflow } from './layout'

// The marketing header in a real browser: jsdom has no layout, so these pin
// what the unit tests cannot (one row, no overflow, the menu breakpoint).
async function headerFits(page: Page) {
  const header = page.locator('header').first()
  const box = await header.boundingBox()
  // One row: py-3 plus a 32px CTA is 56px; a wrapped row would be ~100px.
  expect(box!.height).toBeLessThanOrEqual(64)
  await expectNoPageOverflow(page)
}

async function resizeText(page: Page, scale: number) {
  await page.evaluate(async (scale) => {
    // Increase the root size without changing the viewport. Snapshot the
    // other sizes first so even fixed-pixel text scales exactly once.
    const elements = Array.from(
      document.querySelectorAll<HTMLElement | SVGElement>('html, body, body *')
    )
    const sizes = elements.map((element) =>
      parseFloat(getComputedStyle(element).fontSize)
    )
    elements.forEach((element, index) => {
      element.style.setProperty(
        'font-size',
        `${sizes[index] * scale}px`,
        'important'
      )
    })
    await document.fonts.ready
  }, scale)
}

async function checkDesktopHeader(
  page: Page,
  path: string,
  { main, toggle, labels, store }: (typeof locales)[number],
  appName: string
) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(path)
  const header = page.getByRole('banner')
  const nav = header.getByRole('navigation', { name: main })
  const app = header.getByRole('link', { name: appName, exact: true })
  const cta = header.getByRole('link', { name: store })

  for (const scale of [1, 2]) {
    await test.step(`${scale * 100}% text`, async () => {
      if (scale === 2) await resizeText(page, scale)
      await expect(nav.getByRole('link')).toHaveText(labels)
      await expect(header.getByRole('button', { name: toggle })).toBeHidden()
      await expect(header.getByRole('link', { name: 'GitHub' })).toBeVisible()
      await expect(app).toHaveAttribute('href', '/app')
      await expect(cta).toHaveAttribute('href', SITE.chromeWebStoreUrl)

      for (const control of await header
        .getByRole('link')
        .or(header.getByRole('button'))
        .all()) {
        await expect(control).toBeInViewport({ ratio: 1 })
        await control.click({ trial: true })
      }
      if (scale === 1) await headerFits(page)
      else await expectNoPageOverflow(page)
    })
  }
}

const locales = [
  {
    path: '/',
    main: 'Main',
    toggle: 'Open menu',
    menu: 'Menu',
    signIn: 'Sign in',
    labels: ['Features', 'How it works', 'Pricing', 'Help'],
    store: 'Add to Chrome',
  },
  {
    path: '/zh',
    main: '主导航',
    toggle: '打开菜单',
    menu: '菜单',
    signIn: '登录',
    labels: ['功能', '使用方法', '价格', '帮助'],
    store: '添加到 Chrome',
  },
]

for (const locale of locales) {
  const { path, main, toggle, menu, labels, store, signIn } = locale
  for (const width of [1024, 1440]) {
    test(`at ${width}px ${path} shows localized nav in one row`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(path)
      const nav = page.getByRole('navigation', { name: main })
      await expect(nav).toBeVisible()
      await expect(nav.getByRole('link')).toHaveText(labels)
      await expect(
        page.getByRole('banner').getByRole('link', { name: 'GitHub' })
      ).toBeVisible()
      await expect(page.getByRole('button', { name: toggle })).toBeHidden()
      await headerFits(page)
    })
  }

  // Widths below 768px carry @mobile (paused, see #1913).
  for (const { width, tag } of [
    { width: 375, tag: '@mobile' },
    { width: 768, tag: [] },
  ]) {
    test(
      `at ${width}px ${path} shows localized section links in the menu`,
      { tag },
      async ({ page }) => {
        await page.setViewportSize({ width, height: 800 })
        await page.goto(path)
        await expect(page.getByRole('navigation', { name: main })).toBeHidden()
        await headerFits(page)

        await page.getByRole('button', { name: toggle }).click()
        const panel = page.getByRole('navigation', { name: menu })
        await expect(panel.getByRole('link')).toHaveText(
          width === 375 ? [...labels, 'GitHub', store] : [...labels, 'GitHub']
        )
        await panel.getByRole('link', { name: labels[0], exact: true }).click()
        await expect(panel).toBeHidden()
        await expect(page).toHaveURL(`${path}#features`)
      }
    )
  }

  const betaPath = path === '/' ? '/beta' : `${path}/beta`
  test(`at 1280px ${betaPath} keeps signed-out header controls usable at 200% text`, async ({
    page,
  }) => {
    await checkDesktopHeader(page, betaPath, locale, signIn)
  })

  test(
    `at 390px ${betaPath} keeps the menu reachable at 100% and 200% text`,
    { tag: '@mobile' },
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 })
      await page.goto(betaPath)
      const header = page.getByRole('banner')
      const app = header.getByRole('link', { name: signIn, exact: true })
      const button = header.getByRole('button', { name: toggle })
      const panel = header.getByRole('navigation', { name: menu })
      await expect(app).toHaveAttribute('href', '/app')

      for (const scale of [1, 2]) {
        await test.step(`${scale * 100}% text`, async () => {
          if (scale === 1) await headerFits(page)
          else await resizeText(page, scale)

          await expect(button).toBeInViewport({ ratio: 1 })
          await expectNoPageOverflow(page)
          await button.click()
          await expect(panel.getByRole('link')).toHaveText([
            ...labels,
            'GitHub',
            store,
          ])
          await page.keyboard.press('Escape')
          await expect(panel).toBeHidden()

          await app.focus()
          await page.keyboard.press('Tab')
          await expect(button).toBeFocused()
          await page.keyboard.press('Enter')
          await expect(panel).toBeVisible()
          await expectNoPageOverflow(page)
          await page.keyboard.press('Escape')
          await expect(panel).toBeHidden()
        })
      }
    }
  )
}

test.describe('signed-in header', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('at 1280px keeps the app link and Store CTA usable at 200% text', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await checkDesktopHeader(page, '/beta', locales[0], 'Go to app')
  })
})

for (const [path, heading] of [
  ['/#compare', 'Learn English as you read'],
  ['/zh#compare', '在阅读中学英语'],
]) {
  test(`opens ${path} at the consolidated walkthrough`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.goto(path)
    const walkthrough = page.getByRole('heading', { name: heading })
    await expect(walkthrough).toBeInViewport({ ratio: 1 })
    const header = await page.getByRole('banner').boundingBox()
    const title = await walkthrough.boundingBox()
    expect(title!.y).toBeGreaterThanOrEqual(header!.y + header!.height)
  })
}
