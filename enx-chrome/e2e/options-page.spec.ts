import { expect, test } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON, UI_ORIGIN } from './auth'
import { clickWord, enableLearningMode, mockBackendFetch, openOptions } from './helpers'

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

test('updates the same Options document after changes in the popover and website Settings', async ({
  page, context, extensionId, signedIn: _signedIn,
}) => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  const worker = await mockBackendFetch(context, {
    aiWordFallback: true,
    wordData: { Origin: 'ai' },
  })
  const options = await context.newPage()
  await openOptions(options, extensionId)
  const checkbox = options.getByTestId('ai-word-fallback-toggle')
  await expect(checkbox).toBeChecked()
  const document = await options.evaluateHandle(() => window.document)

  await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
  await enableLearningMode(page, extensionId)
  const popover = await clickWord(page, 'development')
  await popover.getByTestId('word-popover-ai-badge').click()
  await popover.getByTestId('word-popover-ai-stop').click()
  await expect(popover.getByText(/^Automatic AI lookup is off\. You can/)).toBeVisible()
  await options.bringToFront()
  await expect(checkbox).not.toBeChecked()

  const settings = await context.newPage()
  // Headless Chromium keeps background tabs visible and Playwright emulates focus.
  await options.evaluate(() => window.dispatchEvent(new Event('blur')))
  // The website and extension requests reach the same fixture state.
  await settings.route('**/api/me/preferences', async route => {
    const request = route.request()
    const response = await worker.evaluate(async ({ url, method, body }) => {
      const result = await self.fetch(url, { method, body })
      return { status: result.status, body: await result.text() }
    }, { url: request.url(), method: request.method(), body: request.postData() })
    await route.fulfill({ ...response, contentType: 'application/json' })
  })
  await settings.goto(`${UI_ORIGIN}/settings`)
  const websiteSwitch = settings.getByRole('switch', { name: 'Look up unknown words with AI automatically' })
  await expect(websiteSwitch).not.toBeChecked()
  const saved = settings.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/me/preferences' &&
    response.request().method() === 'PUT' && response.ok()
  )
  await websiteSwitch.click()
  expect(await (await saved).json()).toMatchObject({ aiWordFallback: { effective: true } })
  await options.bringToFront()
  await options.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(checkbox).toBeChecked()
  expect(await document.evaluate(original => original === window.document)).toBe(true)
})
