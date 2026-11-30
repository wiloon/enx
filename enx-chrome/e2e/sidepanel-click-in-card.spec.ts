// ADR-103: a word clicked in a Side Panel card is looked up in a card directly
// below it, without moving what the reader is looking at.
//
// Needs no sign-in: the cards are seeded and the lookup messages are answered
// in the panel page, so only layout, selection and scrolling are real.

import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'

const GLOSS = 'a company that owns a subsidiary abroad'
const LOOKUPS = ['getOneWord', 'recordWordLookup', 'translateWordInContext']

const card = (word: string, extra: object = {}) => ({
  kind: 'word',
  word,
  key: word,
  dictionaryStatus: 'loaded',
  dictionaryChinese: 'n. 词',
  contextStatus: 'none',
  ...extra,
})

const SOURCE = card('multinational', {
  explanationLanguage: 'en',
  senses: [{ pos: 'noun', gloss: GLOSS }],
})

const fillers = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => card(`filler${from + i}`))

// A narrow panel holding `entries`, scrolled so the source card is mid-view.
async function openPanel(
  context: BrowserContext,
  extensionId: string,
  entries: object[]
): Promise<Page> {
  // The panel needs a real owning tab; this extension page seeds its history.
  const owner = await context.newPage()
  await owner.goto(`chrome-extension://${extensionId}/popup.html`)
  const tabId = await owner.evaluate(async cards => {
    const id = (await chrome.tabs.getCurrent())!.id!
    await chrome.storage.session.set({
      [`enx-panel-history:${id}`]: {
        entries: cards,
        cleared: null,
        nextToken: 0,
        claimedSentenceEventIds: [],
        claimedPageWordEventIds: [],
        clearGeneration: 0,
      },
    })
    return id
  }, entries)

  const panel = await context.newPage()
  await panel.addInitScript(lookups => {
    const sent: string[] = []
    ;(globalThis as unknown as { __sent: string[] }).__sent = sent
    const replies: Record<string, object> = {
      getExplanationLanguage: { success: true, explanationLanguage: 'zh-Hans' },
      getOneWord: {
        success: true,
        ecp: { Id: 'w1', Chinese: 'n. 子公司', LoadCount: 1 },
      },
      recordWordLookup: { success: true, queryCount: 2, known: false },
      translateWordInContext: { success: true, chinese: '这里指子公司' },
    }
    const original = chrome.runtime.sendMessage.bind(chrome.runtime) as (
      ...args: unknown[]
    ) => unknown
    chrome.runtime.sendMessage = ((message: unknown, ...rest: unknown[]) => {
      const type = (message as { type?: string })?.type ?? ''
      const callback = rest[rest.length - 1]
      if (!(type in replies) || typeof callback !== 'function')
        return original(message, ...rest)
      if (lookups.includes(type)) sent.push(type)
      // Late enough that the new card is first drawn loading.
      setTimeout(() => callback(replies[type]), 100)
    }) as typeof chrome.runtime.sendMessage
  }, LOOKUPS)
  await panel.setViewportSize({ width: 360, height: 500 })
  await panel.goto(
    `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
  )
  const source = panel.getByTestId('sidepanel-card-multinational')
  await expect(source).toBeVisible()
  await source.evaluate(el => el.scrollIntoView({ block: 'center' }))
  return panel
}

const position = (panel: Page) =>
  panel.getByTestId('sidepanel-card-multinational').evaluate(el => ({
    top: el.getBoundingClientRect().top,
    scrollTop: document.scrollingElement!.scrollTop,
  }))

const order = (panel: Page) =>
  panel
    .locator('[data-testid^="sidepanel-card-"]')
    .evaluateAll(cards =>
      cards.map(el =>
        el.getAttribute('data-testid')!.replace('sidepanel-card-', '')
      )
    )

// A real mouse click on `word` in the gloss, with no auto-scroll by the driver.
async function clickInGloss(panel: Page, word: string) {
  const point = await panel
    .getByText(GLOSS, { exact: true })
    .evaluate((el, word) => {
      const text = el.firstChild as Text
      const start = text.data.indexOf(word)
      const range = document.createRange()
      range.setStart(text, start)
      range.setEnd(text, start + word.length)
      const rect = range.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }, word)
  await panel.mouse.click(point.x, point.y)
}

const sentLookups = (panel: Page) =>
  panel.evaluate(() => (globalThis as unknown as { __sent: string[] }).__sent)

test.describe('Side Panel click in a card (ADR-103)', () => {
  test('inserts the card below the clicked one without moving it', async ({
    context,
    extensionId,
  }) => {
    const panel = await openPanel(context, extensionId, [
      ...fillers(0, 8),
      SOURCE,
      ...fillers(8, 8),
    ])
    const before = await position(panel)
    expect(before.scrollTop).toBeGreaterThan(0)

    await clickInGloss(panel, 'subsidiary')

    const added = panel.getByTestId('sidepanel-card-subsidiary')
    await expect(added).toContainText('这里指子公司')
    await expect(added).toContainText('2')
    const cards = await order(panel)
    expect(cards[cards.indexOf('multinational') + 1]).toBe('subsidiary')
    expect(await position(panel)).toEqual(before)
    expect((await sentLookups(panel)).sort()).toEqual([...LOOKUPS].sort())
  })

  test('flashes a visible match above, leaving order and scroll alone', async ({
    context,
    extensionId,
  }) => {
    const panel = await openPanel(context, extensionId, [
      ...fillers(0, 8),
      card('subsidiary'),
      SOURCE,
      ...fillers(8, 8),
    ])
    const match = panel.getByTestId('sidepanel-card-subsidiary')
    await expect(match).toBeInViewport()
    const before = await position(panel)
    const cards = await order(panel)

    await clickInGloss(panel, 'subsidiary')

    await expect(match).toHaveAttribute('data-flash', 'true')
    await expect(match).not.toHaveAttribute('data-flash')
    expect(await order(panel)).toEqual(cards)
    expect(await position(panel)).toEqual(before)
    expect(await sentLookups(panel)).toEqual([])
  })
})
