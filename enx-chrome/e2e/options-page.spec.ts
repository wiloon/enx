import { expect, test } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { mockBackendFetch, openOptions } from './helpers'

test.describe('Options Page', () => {
  test('shows the API server the extension was built for', async ({
    page,
    extensionId,
  }) => {
    await openOptions(page, extensionId)

    await expect(page.getByText('Current Environment')).toBeVisible()
    // The e2e build is a development build (build:e2e).
    await expect(page.getByText('http://localhost:8091')).toBeVisible()
  })

  // The API server is fixed at build time (#231): no switch on the page.
  test('offers no way to switch the API server', async ({
    page,
    extensionId,
  }) => {
    await openOptions(page, extensionId)
    await expect(page.getByText('Current Environment')).toBeVisible()

    await expect(page.locator('input#apiUrl')).toHaveCount(0)
    await expect(page.getByText(/API URL Configuration/i)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0)
  })
})

test.describe('Explanation settings', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('fits both explanation language controls and labels at 375px', async ({
    page,
    context,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await mockBackendFetch(context, { explanationLanguage: 'zh-Hans' })
    await openOptions(page, extensionId)

    const dropdownName = 'Explanation language'
    const checkboxName = 'Show explanation language switches'
    const elements = [
      page.getByRole('combobox', { name: dropdownName }),
      page.getByText(dropdownName, { exact: true }),
      page.getByRole('checkbox', { name: checkboxName }),
      page.getByText(checkboxName, { exact: true }),
    ]
    for (const element of elements) await expect(element).toBeVisible()
    const bounds = await Promise.all(
      elements.map(async element => {
        const box = await element.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(375)
        return box!
      })
    )
    for (const [index, box] of bounds.entries()) {
      for (const other of bounds.slice(index + 1)) {
        const overlaps =
          box.x < other.x + other.width &&
          other.x < box.x + box.width &&
          box.y < other.y + other.height &&
          other.y < box.y + box.height
        expect(overlaps).toBe(false)
      }
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(375)
  })
})
