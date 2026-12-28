import { test, expect, type Page } from '@playwright/test'

// The marketing header in a real browser: jsdom has no layout, so these pin
// what the unit tests cannot (one row, no overflow, the menu breakpoint).
async function headerFits(page: Page) {
  const header = page.locator('header').first()
  const box = await header.boundingBox()
  // One row: py-3 plus a 32px CTA is 56px; a wrapped row would be ~100px.
  expect(box!.height).toBeLessThanOrEqual(64)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  )
  expect(overflow).toBe(false)
}

const locales = [
  {
    path: '/',
    main: 'Main',
    toggle: 'Open menu',
    menu: 'Menu',
    labels: ['Features', 'How it works', 'Pricing', 'Help'],
    store: 'Add to Chrome',
  },
  {
    path: '/zh',
    main: '主导航',
    toggle: '打开菜单',
    menu: '菜单',
    labels: ['功能', '使用方法', '价格', '帮助'],
    store: '添加到 Chrome',
  },
]

for (const { path, main, toggle, menu, labels, store } of locales) {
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
}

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
