import { CN_ORIGIN } from './e2e-projects'
import { test, expect } from './fixtures'

// The public China edition uses the same root theme wiring without Clerk.
test.use({ baseURL: CN_ORIGIN })

test('the website stays light when theme switching is disabled by default', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    localStorage.setItem('enx-theme-preference', 'dark')
    const observer = new MutationObserver(() => {
      if (!document.body) return
      const root = document.documentElement
      root.dataset.initialTheme = root.classList.contains('dark')
        ? 'dark'
        : 'light'
      observer.disconnect()
    })
    observer.observe(document, { childList: true, subtree: true })
  })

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
