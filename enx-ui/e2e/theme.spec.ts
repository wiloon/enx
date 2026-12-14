import type { Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { textContrast } from './theme'

// ADR-087: dark theme with a light/dark/system preference, in a real browser.
const KEY = 'enx-theme-preference'

const isDark = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.contains('dark'))

async function expectDarkPage(page: Page) {
  await expect.poll(() => isDark(page)).toBe(true)
  const bg = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor
  )
  expect(bg).not.toBe('rgb(255, 255, 255)')
  expect(
    await page.evaluate(
      () => getComputedStyle(document.documentElement).colorScheme
    )
  ).toBe('dark')
}

test.describe('dark theme (signed out)', () => {
  test.use({ colorScheme: 'dark' })

  for (const path of ['/', '/pricing', '/reader/sample', '/sign-in']) {
    test(`${path} renders dark`, async ({ page }) => {
      await page.goto(path)
      await expectDarkPage(page)
    })
  }

  test('no flash: .dark is on <html> when <body> is inserted (OS dark)', async ({
    page,
  }) => {
    await page.addInitScript(observeBodyInsertion)
    await page.goto('/')
    expect(await readObserved(page)).toBe(true)
  })

  test.describe('stored dark preference on a light OS', () => {
    test.use({ colorScheme: 'light' })
    test('no flash: .dark is on <html> when <body> is inserted', async ({
      page,
    }) => {
      await page.addInitScript(observeBodyInsertion)
      await page.addInitScript((k) => localStorage.setItem(k, 'dark'), KEY)
      await page.goto('/')
      expect(await readObserved(page)).toBe(true)
    })
  })

  test('system follows an OS change live, without a reload', async ({
    page,
  }) => {
    await page.goto('/')
    await expectDarkPage(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => isDark(page)).toBe(false)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => isDark(page)).toBe(true)
  })

  test('the footer switch keeps the page dark after a reload', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/')
    expect(await isDark(page)).toBe(false)
    const group = page.getByRole('contentinfo').getByRole('radiogroup', {
      name: 'Theme',
    })
    await group.getByText('Dark', { exact: true }).click()
    await expect.poll(() => isDark(page)).toBe(true)
    await page.reload()
    await expectDarkPage(page)
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe(
      'dark'
    )
  })

  for (const [path, size, tag] of [
    ['/', { width: 1440, height: 900 }, undefined],
    ['/zh', { width: 1440, height: 900 }, undefined],
    ['/', { width: 375, height: 800 }, '@mobile'],
    ['/zh', { width: 375, height: 800 }, '@mobile'],
  ] as const) {
    test(
      `${path} header and hero button are readable at ${size.width}px`,
      { tag },
      async ({ page }) => {
        await page.setViewportSize(size)
        await page.goto(path)
        const header = page.getByRole('banner')
        let readable
        if (size.width >= 1024) {
          readable = [
            header.getByRole('navigation').getByRole('link'),
            // The language switch's buttons.
            header.locator('button[lang]'),
          ]
        } else {
          await header.locator('button[aria-controls="site-menu"]').click()
          // Not the brand-filled CTA: its text sits on its own fill.
          readable = [
            page.locator('#site-menu a:not(.bg-brand)'),
            page.locator('#site-menu button[lang]'),
          ]
        }
        for (const group of readable) {
          const items = await group.all()
          expect(items.length).toBeGreaterThan(0)
          for (const item of items) {
            expect(await textContrast(item)).toBeGreaterThanOrEqual(4.5)
          }
        }
        // The secondary CTA appears once extension detection settles.
        const cta = page.locator('main a[href="#how-it-works"]').first()
        await expect(cta).toBeVisible()
        expect(await textContrast(cta)).toBeGreaterThanOrEqual(4.5)
      }
    )
  }
})

test.describe('dark theme (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)
  test.use({ colorScheme: 'dark' })

  for (const path of ['/app', '/settings', '/words']) {
    test(`${path} renders dark`, async ({ page, signedIn }) => {
      void signedIn
      await page.goto(path)
      await expectDarkPage(page)
    })
  }

  test('the settings switch changes the page and survives a reload', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await page.goto('/settings')
    const group = page.getByRole('radiogroup', { name: 'Theme' })
    await group.getByText('Light', { exact: true }).click()
    await expect.poll(() => isDark(page)).toBe(false)
    await page.reload()
    expect(await isDark(page)).toBe(false)
    await group.getByText('Dark', { exact: true }).click()
    await expect.poll(() => isDark(page)).toBe(true)
    await page.reload()
    expect(await isDark(page)).toBe(true)
    await group.getByText('System', { exact: true }).click()
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(() => isDark(page)).toBe(false)
    await page.reload()
    expect(await isDark(page)).toBe(false)
  })
})

// Runs before any page script: records whether <html> carries .dark at the
// moment <body> first appears in the document.
function observeBodyInsertion() {
  const w = window as unknown as { __darkAtBody?: boolean }
  new MutationObserver((_records, observer) => {
    if (document.body) {
      w.__darkAtBody = document.documentElement.classList.contains('dark')
      observer.disconnect()
    }
  }).observe(document, { childList: true, subtree: true })
}

const readObserved = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __darkAtBody?: boolean }).__darkAtBody
  )
