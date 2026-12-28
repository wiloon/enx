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

for (const width of [1024, 1440]) {
  test(`at ${width}px the header shows the nav in one row, with no menu toggle`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    const nav = page.getByRole('navigation', { name: 'Main' })
    await expect(nav.getByRole('link', { name: 'Help' })).toBeVisible()
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'GitHub' })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeHidden()
    await headerFits(page)
  })
}

// Widths below 768px carry @mobile (paused, see #1913).
for (const { width, tag } of [
  { width: 375, tag: '@mobile' },
  { width: 768, tag: [] },
]) {
  test(
    `at ${width}px the section links live in the menu`,
    { tag },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/')
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden()
      await headerFits(page)

      await page.getByRole('button', { name: 'Open menu' }).click()
      const menu = page.getByRole('navigation', { name: 'Menu' })
      await expect(
        menu.getByRole('link', { name: 'Why Catglish' })
      ).toBeVisible()
      await menu.getByRole('link', { name: 'Features' }).click()
      await expect(menu).toBeHidden()
      await expect(page).toHaveURL(/#features$/)
    }
  )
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
