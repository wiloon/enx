import { CN_ORIGIN, ZH_ORIGIN } from './e2e-projects'
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

// The public China edition uses the same root theme wiring without Clerk.
test.use({ baseURL: CN_ORIGIN })

async function seedTheme(page: Page, preference: string) {
  await page.addInitScript((saved) => {
    localStorage.setItem('enx-theme-preference', saved)
    localStorage.setItem('enx-theme-saved-at', '10')
    const observer = new MutationObserver(() => {
      if (!document.body) return
      const root = document.documentElement
      root.dataset.initialTheme = root.classList.contains('dark')
        ? 'dark'
        : 'light'
      observer.disconnect()
    })
    observer.observe(document, { childList: true, subtree: true })
  }, preference)
}

test('the website stays light when theme switching is disabled by default', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await seedTheme(page, 'dark')

  await page.goto('/')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-initial-theme', 'light')
  await expect(root).toHaveCSS('color-scheme', 'light')
  const footer = page.getByRole('contentinfo')
  await expect(footer).toBeAttached()
  await expect(footer.getByRole('radiogroup')).toHaveCount(0)

  await page.emulateMedia({ colorScheme: 'light' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveCSS('color-scheme', 'light')
})

for (const preference of ['light', 'dark', 'system'] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`saved ${preference} with ${colorScheme} OS applies before paint and after hydration`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      await seedTheme(page, preference)
      // /help uses the default layout, /en uses the locale layout.
      await page.goto(ZH_ORIGIN + (colorScheme === 'dark' ? '/help' : '/en'))
      const root = page.locator('html')
      const expected = preference === 'system' ? colorScheme : preference
      await expect(root).toHaveAttribute('data-initial-theme', expected)
      await expect(root).toHaveCSS('color-scheme', expected)
      const group = page.getByRole('contentinfo').getByRole('radiogroup')
      await expect(group.locator(`input[value="${preference}"]`)).toBeChecked()
      const opposite = colorScheme === 'dark' ? 'light' : 'dark'
      await page.emulateMedia({ colorScheme: opposite })
      await expect(root).toHaveCSS(
        'color-scheme',
        preference === 'system' ? opposite : preference
      )
      const choice = preference === 'dark' ? 'light' : 'dark'
      await group.locator(`label:has(input[value="${choice}"])`).click()
      await expect(root).toHaveCSS('color-scheme', choice)
      await expect(group.locator(`input[value="${choice}"]`)).toBeChecked()
    })
  }
}
