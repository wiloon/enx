// Reading positions for one-page books (ADR-081, ADR-082, #897): a lookup
// deep in a long page becomes the book's position; a hidden tab writes it at
// once; reopening the page offers a corner prompt that scrolls back to the
// sentence and highlights it until the next click (ADR-084), leaving a
// closed side panel closed. A changed
// page says it could not find the sentence instead of picking another one.

import type { BrowserContext, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  readingPositionPuts,
  readLegacyBook,
  seedLegacyPosition,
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

/** Serves the fixture at its own address with VARIANT replaced. */
async function serveVariant(page: Page, variant: 'original' | 'rewritten') {
  await page.unroute(`**${PAGE}`)
  await page.route(`**${PAGE}`, async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace(
      "const VARIANT = 'original'",
      `const VARIANT = '${variant}'`
    )
    await route.fulfill({ response, body })
  })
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
const notice = (page: Page) => page.getByTestId('reading-position-notice')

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
    await seedLegacyPosition(page, bookKey, SENTENCE, (await page.locator('article p').allTextContents()).join(' '))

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
    await prompt(page)
      .getByRole('button', { name: /continue reading/i })
      .click()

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

  test('the panel reveals the latest position and a distinct pin, with a ratio fallback after an edit', async ({
    context,
    page,
    extensionId,
  }) => {
    await serveVariant(page, 'original')
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
    const bookKey = new URL(page.url()).href
    await enableLearningMode(page, extensionId)
    const panel = await openSidePanel(context, extensionId, PAGE)
    await page.bringToFront()
    const pinPopover = await clickWord(page, 'slowly', '#p80')
    await pinPopover.getByTestId('word-popover-sentence-translation').click()
    await panel.getByRole('button', { name: 'Pin', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Pinned', exact: true })).toBeDisabled()
    await page.bringToFront()
    await readDeepAndHide(context, page)
    await expect.poll(async () => (await readingPositionPuts(context)).at(-1)?.anchor.sentence).toBe(SENTENCE)
    await seedLegacyPosition(page, bookKey, SENTENCE, (await page.locator('article p').allTextContents()).join(' '))
    await expect(panel.getByText(SENTENCE, { exact: true })).toBeVisible()

    const positionJump = panel.getByRole('button', { name: 'Jump to reading position' })
    for (const [paragraph, jump, sentence] of [
      ['#p150', positionJump, SENTENCE],
      ['#p80', panel.getByRole('button', { name: 'Jump to pin' }),
        'The captain read chart number 80 slowly.'],
    ] as const) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page.locator(paragraph)).not.toBeInViewport()
      await jump.click()
      await expect(page.locator(paragraph)).toBeInViewport()
      await expect.poll(() => flashedText(page)).toEqual([sentence])
      // eslint-disable-next-line no-restricted-syntax -- Fixed wait: checks that a panel jump stays highlighted.
      await page.waitForTimeout(3000)
      expect(await flashedText(page)).toEqual([sentence])
    }

    await serveVariant(page, 'rewritten')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await page.evaluate(() => window.scrollTo(0, 0))
    await positionJump.click()

    await expect(notice(page)).toContainText("Couldn't find your last sentence")
    await expect(page.locator('#p150')).toBeInViewport()
    expect(await flashedText(page)).toEqual([])
    // The old position stands: the rewritten page recorded nothing.
    expect((await readLegacyBook(context, bookKey))?.position?.sentence).toBe(SENTENCE)
  })
})
