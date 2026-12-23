import { CN_ORIGIN, ZH_ORIGIN } from './e2e-projects'
import type { Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { stubReturningUser } from './welcome-fixtures'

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

for (const [origin, enabled] of [
  [CN_ORIGIN, false],
  [ZH_ORIGIN, true],
] as const) {
  test(`public theme policy reports switching enabled=${enabled}`, async ({
    request,
  }) => {
    const response = await request.get(`${origin}/theme-policy`, {
      maxRedirects: 0,
    })
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toBe('no-store')
    expect(await response.json()).toEqual({ themeSwitchEnabled: enabled })
  })
}

for (const preference of ['dark', 'system'] as const) {
  test(`the website stays light with saved ${preference} when switching is disabled by default`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await seedTheme(page, preference)

    await page.goto('/')
    const root = page.locator('html')
    await expect(root).toHaveAttribute('data-initial-theme', 'light')
    await expect(root).toHaveCSS('color-scheme', 'light')
    const footer = page.getByRole('contentinfo')
    await expect(footer).toBeAttached()
    await expect(footer.getByRole('radiogroup')).toHaveCount(0)

    const storedTheme = () =>
      page.evaluate(() => ({
        preference: localStorage.getItem('enx-theme-preference'),
        savedAt: localStorage.getItem('enx-theme-saved-at'),
      }))
    expect(await storedTheme()).toEqual({ preference, savedAt: '10' })

    await page.emulateMedia({ colorScheme: 'light' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(root).toHaveCSS('color-scheme', 'light')
    expect(await storedTheme()).toEqual({ preference, savedAt: '10' })
  })
}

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

test.describe('locked Settings', { tag: '@signed-in' }, () => {
  test.use({ baseURL: 'http://localhost:3000' })
  skipWithoutLogin(test)

  test.beforeEach(async ({ page, signedIn }) => {
    void signedIn
    await stubReturningUser(page)
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          id: 'theme-user',
          name: 'Theme User',
          email: 'theme@example.com',
          status: 'active',
          isAdmin: false,
          avatarUrl: '',
          createdAt: '2026-01-01T00:00:00Z',
          betaPrograms: [],
        },
      })
    )
  })

  for (const preference of ['dark', 'system']) {
    test(`shows fixed Light with saved ${preference}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' })
      await seedTheme(page, preference)
      await page.addInitScript(() => {
        const calls: string[] = []
        Object.defineProperty(window, 'themeBridgeCalls', { value: calls })
        Object.defineProperty(window, 'chrome', {
          configurable: true,
          value: {
            runtime: {
              sendMessage: (
                _id: string,
                message: { type: string },
                callback: (response: unknown) => void
              ) => {
                calls.push(message.type)
                callback({
                  ok: true,
                  record: { preference: 'dark', updatedAt: 20 },
                })
              },
            },
          },
        })
      })
      await page.goto('/settings')
      const root = page.locator('html')
      await expect(root).toHaveAttribute('data-initial-theme', 'light')
      const group = page.getByRole('radiogroup', { name: 'Theme' })
      await expect(group).toBeVisible()
      await expect(
        page.getByText('Theme switching is unavailable in this release.')
      ).toBeVisible()
      await expect(group.getByRole('radio', { name: 'Light' })).toBeChecked()
      for (const choice of ['Light', 'Dark', 'System']) {
        const radio = group.getByRole('radio', { name: choice })
        await expect(radio).toBeDisabled()
        await group
          .locator('label')
          .filter({ hasText: choice })
          .click({ force: true })
        await radio.evaluate((element) => element.focus())
        await expect(radio).not.toBeFocused()
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('Space')
      }
      await expect(group.getByRole('radio', { name: 'Light' })).toBeChecked()
      await page.emulateMedia({ colorScheme: 'light' })
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect(root).toHaveCSS('color-scheme', 'light')
      expect(
        await page.evaluate(() => ({
          preference: localStorage.getItem('enx-theme-preference'),
          savedAt: localStorage.getItem('enx-theme-saved-at'),
          calls: Reflect.get(window, 'themeBridgeCalls').filter(
            (type: string) =>
              type === 'enx:get-theme' || type === 'enx:set-theme'
          ),
        }))
      ).toEqual({ preference, savedAt: '10', calls: [] })
    })
  }

  test('stats and reader keep native keyboard selection in locked mode', async ({
    page,
  }) => {
    await page.route('**/api/stats/series?**', (route) =>
      route.fulfill({ json: { points: [] } })
    )
    await page.goto('/stats')
    for (const [groupName, initial, next] of [
      ['Bucket size', 'Day', 'Week'],
      ['Measure', 'Words read', 'Articles'],
    ]) {
      const group = page.getByRole('radiogroup', { name: groupName })
      const current = group.getByRole('radio', { name: initial })
      await expect(current).toBeChecked()
      await current.focus()
      await page.keyboard.press('ArrowRight')
      await expect(group.getByRole('radio', { name: next })).toBeChecked()
    }
    await page.route('**/api/reader/documents', (route) =>
      route.fulfill({ json: { documents: [] } })
    )
    await page.route('**/api/reader/documents/*', (route) =>
      route.fulfill({ status: 500, json: { message: 'save failed' } })
    )
    await page.goto('/reader')
    await page
      .getByRole('textbox', { name: 'Paste English text' })
      .fill('Some text.')
    await page.getByRole('button', { name: 'Start reading' }).click()
    const width = page.getByRole('radiogroup', { name: 'Reading width' })
    const medium = width.getByRole('radio', { name: 'Medium' })
    await expect(medium).toBeChecked()
    await medium.focus()
    await page.keyboard.press('ArrowRight')
    await expect(width.getByRole('radio', { name: 'Wide' })).toBeChecked()
    expect(
      await page.evaluate(() => localStorage.getItem('enx.reader.width'))
    ).toBe('wide')
  })
})
