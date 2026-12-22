// ADR-103: a word clicked in a Side Panel card is looked up in a card directly
// below it, without moving what the reader is looking at.
//
// Needs no sign-in: the cards are seeded and the lookup messages are answered
// in the panel page, so only layout, selection and scrolling are real.

import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { expectNoOverlap } from './layout-assertions'
import { setPreference } from './theme-preference'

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
      card('subsidiary', { explanationLanguage: 'en' }),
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

for (const theme of ['light', 'dark'] as const) {
  test(`nested bilingual word at narrow and wide widths in ${theme}`, async ({
    context,
    extensionId,
  }) => {
    await setPreference(context, theme)
    const panel = await openPanel(context, extensionId, [
      SOURCE,
      {
        kind: 'sentence',
        id: 'sentence-bilingual',
        sentence: 'A great day.',
        clickedWord: '',
        status: 'loaded',
        chinese: '美好的一天',
        words: [
          card('great', {
            pronunciation: 'greɪt',
            contextStatus: 'loaded',
            contextChinese: '很棒的',
          }),
          card('great', {
            explanationLanguage: 'en',
            pronunciationUS: '/ɡreɪt/',
            contextStatus: 'loaded',
            contextLanguage: 'en',
            contextChinese: 'very good',
            senses: [
              { gloss: 'excellent' },
              { gloss: 'large' },
              { gloss: 'important' },
            ],
          }),
        ],
      },
    ])
    const list = panel.getByTestId('sidepanel-sentence-words')
    await expect
      .poll(() =>
        panel.locator('html').evaluate(el => el.classList.contains('dark'))
      )
      .toBe(theme === 'dark')
    for (const width of [320, 600]) {
      await panel.setViewportSize({ width, height: 700 })
      await expect(list.getByText('great', { exact: true })).toHaveCount(1)
      await expect(list.getByText('EN', { exact: true })).toHaveCount(2)
      await expect(list.getByText('中', { exact: true })).toHaveCount(2)
      await expect(list.getByText('excellent')).toBeVisible()
      await expect(list.getByText('很棒的')).toBeVisible()
      for (const expanded of [false, true]) {
        if (expanded) {
          await list.getByRole('button', { name: 'Expand' }).click()
          await expect(list.getByText('important')).toBeVisible()
        }
        const removeChinese = list.getByRole('button', {
          name: 'Remove great (中)',
        })
        const removeEnglish = list.getByRole('button', {
          name: 'Remove great (EN)',
        })
        await removeChinese.focus()
        await removeEnglish.hover()
        await expect(removeChinese).toHaveCSS('opacity', '1')
        await expect(removeEnglish).toHaveCSS('opacity', '1')
        const boxes = []
        // Measure rendered text, since a block label spans its entire row.
        const labels = [
          'great',
          'US /ɡreɪt/',
          'EN',
          '中',
          '很棒的',
          'very good',
          'n. 词',
          'excellent',
          'large',
        ]
        if (expanded) labels.push('important')
        for (const label of labels) {
          const items = list.getByText(label, { exact: true })
          expect(await items.count(), label).toBeGreaterThan(0)
          for (const item of await items.all()) {
            await expect(item).toBeVisible()
            boxes.push(
              await item.evaluate(el => {
                const range = document.createRange()
                range.selectNodeContents(el)
                const { x, y, width, height } = range.getBoundingClientRect()
                return { x, y, width, height }
              })
            )
          }
        }
        for (const control of [
          removeChinese,
          removeEnglish,
          list.getByRole('button', { name: expanded ? 'Collapse' : 'Expand' }),
        ]) {
          await expect(control).toBeVisible()
          const bounds = await control.boundingBox()
          expect(bounds).not.toBeNull()
          boxes.push(bounds!)
        }
        expectNoOverlap(boxes)
      }
      await list.getByRole('button', { name: 'Collapse' }).click()
      expect(
        await panel.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      ).toBe(true)
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(
        true
      )
    }
    const remove = list.getByRole('button', { name: 'Remove great (EN)' })
    await remove.hover()
    await remove.click()
    await expect(list.getByText('excellent')).toHaveCount(0)
    await expect(list.getByText('很棒的')).toBeVisible()
    expect(await sentLookups(panel)).toEqual([])
  })
}
