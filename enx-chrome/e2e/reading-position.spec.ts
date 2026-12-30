// Reading positions for one-page books (ADR-081, ADR-082, #897): a lookup
// deep in a long page becomes the book's position; a hidden tab writes it at
// once; reopening the page offers a corner prompt that scrolls back to the
// sentence and highlights it until the next click (ADR-084), leaving a
// closed side panel closed.

import type { BrowserContext, Locator, Page } from '@playwright/test'
import { buildReadingAnchor } from '../src/lib/readingAnchor'
import { checkAnchor, normalizeWhitespace } from '../src/lib/readingPositions'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  readingPositionPuts,
  readLegacyBook,
} from './helpers'

const PAGE = '/reading-position.html'
const SENTENCE = 'The captain read chart number 150 slowly.'
const WRITE_DEBOUNCE_MS = 2000

async function sidePanelsOpen(context: BrowserContext): Promise<number> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    async () =>
      (
        await chrome.runtime.getContexts({
          contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
        })
      ).length
  )
}

const flashedText = (page: Page) =>
  page.evaluate(() => {
    const registry = (
      CSS as unknown as { highlights: Map<string, Iterable<Range>> }
    ).highlights
    const flash = registry.get('enx-active-sentence') // ADR-084
    return flash ? [...flash].map(range => range.toString()) : []
  })

const prompt = (page: Page) => page.getByTestId('reading-position-prompt')
const continueReading = (page: Page) =>
  prompt(page).getByRole('button', { name: /continue reading/i }).click()
const fixtureText = async (element: Locator) =>
  normalizeWhitespace((await element.textContent()) ?? '')

/**
 * Tells the content script its tab went hidden. Headless Chromium reports
 * every tab as visible, a background tab included, so the hidden state is
 * set in the content script's own isolated world, where its listener reads
 * it, and the browser's visibilitychange event is fired there.
 */
async function hideTab(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page)
  const worlds: { id: number; name: string; type?: string }[] = []
  cdp.on('Runtime.executionContextCreated', ({ context: world }) => {
    worlds.push({
      id: world.id,
      name: world.name,
      type: (world.auxData as { type?: string } | undefined)?.type,
    })
  })
  await cdp.send('Runtime.enable')
  const isolated = worlds.filter(world => world.type === 'isolated')
  expect(isolated.length, 'the content script world').toBeGreaterThan(0)
  for (const world of isolated) {
    await cdp.send('Runtime.evaluate', {
      contextId: world.id,
      expression: `
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => 'hidden',
        })
        document.dispatchEvent(new Event('visibilitychange'))
      `,
    })
  }
  await cdp.detach()
}

/** Looks a word up deep in the book, then hides the tab. */
async function readDeepAndHide(context: BrowserContext, page: Page) {
  const popover = await clickWord(page, 'slowly', '#p150')
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await hideTab(context, page)
}

test.describe('Reading position on a one-page book', () => {
  // ADR-121: a real Clerk session; skipped (not faked) without credentials.
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test.beforeEach(async ({ context, signedIn: _signedIn }) => {
    await mockBackendFetch(context, {
      wordData: { Id: 'w-stub', LoadCount: 1, Known: false },
      reviewWords: [],
    })
  })

  test('a lookup deep in the page is written when the tab hides, and the prompt jumps back to it', async ({
    context,
    page,
    extensionId,
  }) => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
    const bookKey = new URL(page.url()).href
    await enableLearningMode(page, extensionId)
    await expect(prompt(page)).toHaveCount(0)

    await readDeepAndHide(context, page)

    // Written by the hidden tab's flush, before the 2 s debounce would have.
    await expect.poll(() => readingPositionPuts(context)).toMatchObject([
      { bookKey, anchor: { sentence: SENTENCE, sourceUrl: bookKey } },
    ])
    const [put] = await readingPositionPuts(context)
    expect(put.receivedAt - put.anchor.occurredAt).toBeLessThan(WRITE_DEBOUNCE_MS)
    expect(await readLegacyBook(context, bookKey)).toBeUndefined()

    await page.reload({ waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await expect(prompt(page)).toBeVisible()
    await expect(prompt(page)).toContainText(
      'The captain read chart number 150'
    )

    // Bottom-right corner, clear of the pin hint at the top right.
    const viewport = page.viewportSize()!
    const box = (await prompt(page).boundingBox())!
    expect(viewport.width - (box.x + box.width)).toBeLessThan(40)
    expect(viewport.height - (box.y + box.height)).toBeLessThan(40)

    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(page.locator('#p150')).not.toBeInViewport()
    await continueReading(page)

    await expect(page.locator('#p150')).toBeInViewport()
    await expect.poll(() => flashedText(page)).toEqual([SENTENCE])
    await expect(prompt(page)).toHaveCount(0)
    expect(await sidePanelsOpen(context)).toBe(0)
    // ADR-084: the highlight outlasts any brief flash and clears on the
    // user's next click, like ADR-025's active sentence.
    // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts the highlight lasts; a duration, not an event.
    await page.waitForTimeout(3000)
    expect(await flashedText(page)).toEqual([SENTENCE])
    await page.mouse.click(5, 5)
    await expect.poll(() => flashedText(page)).toEqual([])
  })

  test('Continue reading scrolls proportionally when the saved sentence is missing', async ({
    context,
    page,
    extensionId,
  }) => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
    const bookKey = page.url()
    const article = page.locator('article')
    const original = await fixtureText(article)
    const originalAnchor = buildReadingAnchor(
      original,
      original.indexOf(SENTENCE),
      SENTENCE,
      { sourceUrl: bookKey, title: await page.title() },
      Date.now()
    )
    const saved = checkAnchor(bookKey, originalAnchor)
    if (!saved.ok) throw new Error(`Invalid fixture reading position: ${saved.code}`)
    const { anchor } = saved

    const [worker] = context.serviceWorkers()
    const status = await worker.evaluate(async ({ bookKey, anchor }) => {
      const response = await fetch(new URL('/api/reading-positions', bookKey).href, {
        method: 'PUT',
        body: JSON.stringify({ bookKey, anchor }),
      })
      return response.status
    }, { bookKey, anchor })
    expect(status).toBe(200)

    await page.route(bookKey, async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace("VARIANT = 'original'", "VARIANT = 'rewritten'")
      await route.fulfill({ response, body })
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    const rewritten = await fixtureText(article)
    expect(rewritten).not.toContain(SENTENCE)

    const rawParagraph = article.locator('#p150')
    const proportionalParagraph = article.locator('#p300')
    const scaledOffset = Math.round((anchor.offset / anchor.articleLength) * rewritten.length)
    // Verify the fixture's two target paragraphs in normalized article-text coordinates.
    for (const [paragraph, offset] of [
      [rawParagraph, anchor.offset],
      [proportionalParagraph, scaledOffset],
    ] as const) {
      const text = await fixtureText(paragraph)
      const start = rewritten.indexOf(text)
      expect(start).toBeGreaterThanOrEqual(0)
      expect(offset).toBeGreaterThanOrEqual(start)
      expect(offset).toBeLessThan(start + text.length)
    }

    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await expect(prompt(page)).toContainText(SENTENCE)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
    await expect(proportionalParagraph).not.toBeInViewport()
    await continueReading(page)

    await expect(proportionalParagraph).toBeInViewport()
    await expect(rawParagraph).not.toBeInViewport()
    const notice = page.getByTestId('reading-position-notice')
    await expect(notice).toBeVisible()
    await expect(notice).toContainText("Couldn't find your last sentence")
    expect(await flashedText(page)).toEqual([])
  })
})
