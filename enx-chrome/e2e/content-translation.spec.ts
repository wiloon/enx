// NOTE (ADR-011 issue #11 / #14): highlighting is painted with the CSS Custom
// Highlight API -- there are no `.enx-word` marker elements. Lookups are
// coordinate clicks on word text (clickWordAndWaitForPopup).

import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  afterNextFrames,
  clickWordAndWaitForPopup,
  enableLearningMode,
  getHighlightedWords,
  waitForContentScript,
} from './helpers'

test.describe('Content Script - Translation Popup', () => {
  // ADR-037: a real Clerk session; skipped (not faked) without credentials.
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test.beforeEach(async ({ page, extensionId, signedIn: _signedIn }) => {
    // Navigate and enable learning mode on local test page
    await page.goto('/test-page.html', {
      waitUntil: 'domcontentloaded',
    })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
  })

  test('should show translation popup when clicking highlighted word', async ({
    page,
  }) => {
    // Click first highlighted word
    await clickWordAndWaitForPopup(page, 0)

    // Check popup is visible
    const popup = page.locator('#enx-anchored-overlay')
    await expect(popup).toBeVisible()
  })

  test('translation popup should contain word and translation', async ({
    page,
  }) => {
    await clickWordAndWaitForPopup(page, 0)

    const popup = page.locator('#enx-anchored-overlay')

    // Should show the word in header
    await expect(
      popup.locator('[data-testid="word-popover-header"] h3')
    ).toBeVisible()

    // Should show translation content or loading state
    await expect(
      popup.locator('[data-testid="word-popover-content"]')
    ).toBeVisible()
  })

  test('should close translation popup when clicking outside', async ({
    page,
  }) => {
    await clickWordAndWaitForPopup(page, 0)

    // Popup should be visible
    await expect(page.locator('#enx-anchored-overlay')).toBeVisible()

    // The click-outside listener is attached a task after the overlay opens.
    await afterNextFrames(page)

    // Click on an empty area (header of page)
    const header = page.locator('h1').first()
    await header.click()

    await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)
  })

  test('should show different translations for different words', async ({
    page,
  }) => {
    // Click first word
    await clickWordAndWaitForPopup(page, 0)
    const firstWord = await page
      .locator('#enx-anchored-overlay [data-testid="word-popover-header"] h3')
      .textContent()

    // Close popup (its click-outside listener is attached a task after it opens)
    // Viewport coordinates: a position relative to the centred <body> landed
    // inside the overlay, which then stayed open.
    await afterNextFrames(page)
    await page.mouse.click(5, 5)
    await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)

    // Click the first highlighted word with different text: the page repeats
    // words, so index 1 can be the same word again (e.g. a title and heading).
    const words = await getHighlightedWords(page)
    const otherIndex = words.findIndex(
      w => w.text.toLowerCase() !== words[0].text.toLowerCase()
    )
    expect(otherIndex).toBeGreaterThan(0)
    await clickWordAndWaitForPopup(page, otherIndex)
    const secondWord = await page
      .locator('#enx-anchored-overlay [data-testid="word-popover-header"] h3')
      .textContent()

    // Words should be different
    expect(firstWord).not.toBe(secondWord)
  })

  // REMOVED (ADR-011 issue #11 / #14): 'should maintain consistent underline
  // thickness after translation'. It guarded an inline-style
  // `text-decoration-thickness` drift bug on the old `<u class="enx-word">`
  // element when its colour was updated post-translation. Under the CSS Custom
  // Highlight API the underline is drawn entirely from the injected
  // `::highlight(enx-hl-N)` rule -- there is no per-word element and no inline
  // style to drift, and `getComputedStyle` cannot read a custom-highlight
  // pseudo. The paint-stability concern (a word staying highlighted across a
  // bucket change) is covered by content-popup-shadow-dom.spec.ts's Mark Known
  // test and word-highlight-toggle.spec.ts.
})
