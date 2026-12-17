// NOTE (ADR-011 issue #11 / #14): highlighting is painted with the CSS Custom
// Highlight API -- there are no `.enx-word` marker elements. Counts come from
// `CSS.highlights` range totals; lookups are coordinate clicks on word text.

import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import type { WordData } from '../src/types'
import { expect, test } from './fixtures'
import {
  enableLearningMode,
  getHighlightNames,
  getHighlightedWordsCount,
  HIGHLIGHT_NAME_PREFIX,
  openMixedReading,
  waitForContentScript,
} from './helpers'

test.describe('Content Script - Word Highlighting', () => {
  // ADR-121: a real Clerk session; skipped (not faked) without credentials.
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  // Sign in before every test; the tests themselves drive the page.
  test.beforeEach(async ({ signedIn: _signedIn }) => {})

  test('paints and repaints the review word only in the English block', async ({
    page,
    extensionId,
    context,
  }) => {
    await openMixedReading(page, extensionId)
    const underlines = () =>
      page.evaluate(prefix => {
        const matches: string[] = []
        for (const [name, ranges] of CSS.highlights) {
          if (!name.startsWith(prefix)) continue
          for (const range of ranges) {
            if (range.toString() !== 'Kubernetes') continue
            const block = range.startContainer.parentElement?.closest('p')
            matches.push(`${block?.id}:${name}`)
          }
        }
        return matches.sort()
      }, HIGHLIGHT_NAME_PREFIX)

    expect(await underlines()).toEqual(['english-block:enx-hl-1'])

    const worker = context
      .serviceWorkers()
      .find(sw => sw.url().startsWith(`chrome-extension://${extensionId}/`))!
    const result = await worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url })
      return chrome.tabs.sendMessage(tab.id!, {
        action: 'panelWordLookup',
        word: 'kubernetes',
        ecp: {
          Key: 'kubernetes',
          English: 'Kubernetes',
          Chinese: '容器编排平台',
          Pronunciation: '',
          LoadCount: 4,
          Known: false,
          WordType: 0,
        } satisfies WordData,
      })
    }, page.url())
    expect(result.success).toBe(true)
    expect(await underlines()).toEqual(['english-block:enx-hl-2'])
  })

  test('should highlight words on test page', async ({ page, extensionId }) => {
    // Navigate to local test page
    await page.goto('/test-page.html', {
      waitUntil: 'domcontentloaded',
    })

    // Enable learning mode
    await enableLearningMode(page, extensionId)

    // Wait for content script to process
    await waitForContentScript(page)

    // Check that words are highlighted
    const count = await getHighlightedWordsCount(page)
    expect(count).toBeGreaterThan(0)
  })

  // #231: the fixture origin gets the content script through
  // VITE_CONTENT_SCRIPT_ORIGINS but is not an enx-ui origin, so it stays an
  // ordinary site: no Reader gate and neither data-enx-* stamp.
  test('keeps the fixture page an ordinary site without enx-ui stamps', async ({
    page,
    extensionId,
  }) => {
    await page.goto('/test-page.html', {
      waitUntil: 'domcontentloaded',
    })

    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)

    expect(await getHighlightedWordsCount(page)).toBeGreaterThan(0)
    const html = page.locator('html')
    await expect(html).not.toHaveAttribute('data-enx-extension')
    await expect(html).not.toHaveAttribute('data-enx-learning')
  })

  test('should not highlight words when learning mode is disabled', async ({
    page,
  }) => {
    await page.goto('/test-page.html', {
      waitUntil: 'domcontentloaded',
    })

    // Don't enable learning mode.
    // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts nothing gets painted; no event marks "won't".
    await page.waitForTimeout(2000)

    // Should not have highlighted words
    const count = await getHighlightedWordsCount(page)
    expect(count).toBe(0)
  })

  test('should register highlighted words in the CSS Highlight API', async ({
    page,
    extensionId,
  }) => {
    await page.goto('/test-page.html', {
      waitUntil: 'domcontentloaded',
    })

    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)

    // The CSS Highlight API registry should carry at least one `enx-hl-*`
    // bucket, and those buckets should hold ranges.
    const names = await getHighlightNames(page)
    expect(names.length).toBeGreaterThan(0)
    expect(names.every(n => n.startsWith('enx-hl-'))).toBe(true)
    expect(await getHighlightedWordsCount(page)).toBeGreaterThan(0)
  })

  test('should work on different pages', async ({ page, extensionId }) => {
    // Test on a different local page
    await page.goto('/typescript-page.html', {
      waitUntil: 'domcontentloaded',
    })

    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)

    const count = await getHighlightedWordsCount(page)
    expect(count).toBeGreaterThan(0)
  })
})
