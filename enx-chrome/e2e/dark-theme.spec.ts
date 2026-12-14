import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import {
  clickWordAndWaitForPopup,
  enableLearningMode,
  mockBackendFetch,
  waitForContentScript,
} from './helpers'

// ADR-087: the word popover follows the ENX theme (the stored preference, or
// the system scheme under `system`), never the host page's tone.

const THEME_KEY = 'enx-theme-preference'

async function setPreference(context: BrowserContext, preference: string) {
  await context.serviceWorkers()[0].evaluate(
    async ({ key, preference }) => {
      await chrome.storage.local.set({
        [key]: { preference, updatedAt: Date.now() },
      })
    },
    { key: THEME_KEY, preference }
  )
}

async function popoverBackground(
  context: BrowserContext,
  page: Page,
  extensionId: string
) {
  await mockBackendFetch(context, {
    wordData: {
      Id: 'w-hello',
      English: 'hello',
      Chinese: 'int. 你好',
      Pronunciation: '',
      Origin: 'ecdict',
      LoadCount: 1,
      Known: false,
    },
  })
  await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
  await enableLearningMode(page, extensionId)
  await page.bringToFront()
  await waitForContentScript(page)
  await clickWordAndWaitForPopup(page)
  return page
    .locator('#enx-anchored-overlay .bg-background')
    .first()
    .evaluate(card => getComputedStyle(card).backgroundColor)
}

// Lightness of the first oklch/lab-style channel is awkward across engines, so
// compare the sRGB-ish luminance of whatever colour string Chrome reports.
async function isDark(page: Page, colour: string) {
  return page.evaluate(value => {
    const canvas = document.createElement('canvas').getContext('2d')!
    // Seed with white so an unparsable colour reads as light, never dark.
    canvas.fillStyle = '#fff'
    canvas.fillStyle = value
    canvas.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
    // A transparent background paints nothing: it proves no theme colour.
    if (a !== 255) throw new Error(`background is not opaque: ${value}`)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.35
  }, colour)
}

test.describe('Word popover theme', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('is dark under system when the OS scheme is dark', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await setPreference(context, 'system')
    const background = await popoverBackground(context, page, extensionId)
    expect(await isDark(page, background)).toBe(true)
  })

  test('is dark when the preference is dark under a light scheme', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await setPreference(context, 'dark')
    const background = await popoverBackground(context, page, extensionId)
    expect(await isDark(page, background)).toBe(true)
  })
})
