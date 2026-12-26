// ADR-103: a word clicked in a Side Panel card is looked up in a card directly
// below it, without moving what the reader is looking at.
//
// Needs no sign-in: the cards are seeded and the lookup messages are answered
// in the panel page, so only layout, selection and scrolling are real.

import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import {
  fixturePronunciationRecording,
  mockBackendFetch,
  pronunciationPosts,
  stubWikimediaAudio,
} from './helpers'
import { expectNoOverlap } from './layout-assertions'
import { setPreference } from './theme-preference'
import { mockPanelMessages, sentPanelMessages as sentLookups } from './panel-message-mock'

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

async function seedOwnerTab(
  context: BrowserContext,
  extensionId: string,
  entries: object[]
): Promise<number> {
  // The panel needs a real owning tab; this extension page seeds its history.
  const owner = await context.newPage()
  await owner.goto(`chrome-extension://${extensionId}/popup.html`)
  return owner.evaluate(async cards => {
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
}

// A narrow panel holding `entries`, scrolled so the source card is mid-view.
async function openPanel(
  context: BrowserContext,
  extensionId: string,
  entries: object[],
  preference = 'zh-Hans'
): Promise<Page> {
  const tabId = await seedOwnerTab(context, extensionId, entries)

  const panel = await context.newPage()
  await mockPanelMessages(panel, LOOKUPS, {
    getExplanationLanguage: { success: true, explanationLanguage: preference },
    getPreferences: { success: true, data: {
      aiWordFallback: { value: null, effective: true, editable: true },
      aiWordFallbackNoticeAck: { value: null, effective: false, editable: true },
      explanationLanguage: { value: null, effective: preference, editable: true },
    } },
    getOneWord: {
      success: true,
      ecp: { Id: 'w1', Chinese: 'n. 子公司', LoadCount: 1, ExplanationLanguage: 'zh-Hans' },
    },
    recordWordLookup: { success: true, queryCount: 2, known: false },
    translateWordInContext: { success: true, chinese: '这里指子公司', explanationLanguage: 'zh-Hans' },
  }, {
    getOneWord: { success: true, ecp: { Id: 'w1', ExplanationLanguage: 'en', Senses: [{ gloss: 'a controlled company' }] } },
    translateWordInContext: { success: true, chinese: 'a branch of a larger firm', explanationLanguage: 'en' },
  })
  await panel.setViewportSize({ width: 360, height: 500 })
  await panel.goto(
    `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
  )
  await expect(panel.getByRole('button', { name: preference === 'en' ? 'English' : 'Simplified Chinese' })).toHaveAttribute('aria-pressed', 'true')
  const source = panel.getByTestId('sidepanel-card-multinational').first()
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
async function clickInGloss(panel: Page, word: string, text = GLOSS) {
  const point = await panel
    .getByText(text, { exact: true })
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
    ], 'en')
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

for (const [preference, nested] of [['en', true], ['zh-Hans', true], ['en', false], ['zh-Hans', false]] as const) {
  test(`${preference} switch reuses both ${nested ? 'nested' : 'top-level'} word variants`, async ({ context, extensionId }) => {
    const sentence = 'A subsidiary abroad.'
    const panel = await openPanel(context, extensionId, nested ? [{
      kind: 'sentence', id: 'switch-fixture', sentence, clickedWord: '', status: 'loaded',
      chinese: '海外子公司。', words: [SOURCE],
    }] : [SOURCE], preference)
    await panel.setViewportSize({ width: 500, height: 850 })
    const original = panel.getByText(nested ? sentence : GLOSS, { exact: true })
    const first = preference === 'en' ? 'English' : 'Simplified Chinese'
    const second = preference === 'en' ? 'Simplified Chinese' : 'English'
    const list = nested ? panel.getByTestId('sidepanel-sentence-words') : panel.locator('body')
    for (const [index, language] of [first, second, first].entries()) {
      await panel.getByRole('button', { name: language }).click()
      await original.scrollIntoViewIfNeeded()
      await clickInGloss(panel, 'subsidiary', nested ? sentence : GLOSS)
      await expect(list.getByTestId('sidepanel-card-subsidiary')).toHaveCount(Math.min(index + 1, 2))
      await expect.poll(async () => (await sentLookups(panel)).length).toBe(3 * Math.min(index + 1, 2))
    }
    await expect(list.getByText('subsidiary', { exact: true })).toHaveCount(1)
    await expect(list.getByText('a controlled company')).toBeVisible()
    await expect(list.getByText('这里指子公司')).toBeVisible()
    await expect(original).toBeVisible()
    if (!nested) await expect(panel.getByText('History · 2')).toBeVisible()
  })
}

for (const nested of [true, false]) {
  test(`inserts below a nonadjacent bilingual ${nested ? 'nested' : 'top-level'} source without moving the viewport`, async ({ context, extensionId }) => {
    const words = [
      ...fillers(0, 8),
      card('multinational', { dictionaryChinese: '跨国公司' }),
      card('other'),
      SOURCE,
      ...fillers(8, 8),
    ]
    const panel = await openPanel(context, extensionId, nested ? [{
      kind: 'sentence', id: 'bilingual-source', sentence: 'A firm.', clickedWord: '', status: 'loaded',
      chinese: '公司。', words,
    }] : words)
    const source = panel.getByTestId('sidepanel-word-group-multinational')
    const sourcePosition = () => source.evaluate(el => ({
      top: el.getBoundingClientRect().top,
      scrollTop: document.scrollingElement!.scrollTop,
      variants: Array.from(el.querySelectorAll('[data-testid^="sidepanel-card-"]'))
        .map(variant => variant.getBoundingClientRect().top),
    }))
    await source.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const variants = source.getByTestId('sidepanel-card-multinational')
    await expect(variants).toHaveCount(2)
    await expect(variants.nth(1).getByText(GLOSS, { exact: true })).toBeInViewport()
    const before = await sourcePosition()
    expect(before.scrollTop).toBeGreaterThan(0)

    await clickInGloss(panel, 'subsidiary')

    const added = panel.getByTestId('sidepanel-card-subsidiary')
    await expect(added).toContainText('这里指子公司')
    await expect.poll(() => order(panel)).toEqual([
      ...fillers(0, 8).map(entry => entry.word),
      'multinational', 'multinational', 'subsidiary', 'other',
      ...fillers(8, 8).map(entry => entry.word),
    ])
    const sourceBounds = (await source.boundingBox())!
    expect((await added.boundingBox())!.y).toBeGreaterThanOrEqual(sourceBounds.y + sourceBounds.height)
    expect(await sourcePosition()).toEqual(before)
    expect((await sentLookups(panel)).sort()).toEqual([...LOOKUPS].sort())
  })
}

for (const [nested, above] of [[true, true], [true, false], [false, true], [false, false]]) {
  test(`nonadjacent ${nested ? 'nested' : 'top-level'} variants ${above ? 'flash above' : 'move below'} their source as a group`, async ({ context, extensionId }) => {
    const zh = card('subsidiary')
    const en = card('subsidiary', { explanationLanguage: 'en', senses: [{ gloss: 'a controlled company' }] })
    const words = above ? [zh, SOURCE, en, card('other')] : [SOURCE, card('other'), zh, card('last'), en]
    const panel = await openPanel(context, extensionId, nested ? [{
      kind: 'sentence', id: 'group-fixture', sentence: 'A firm.', clickedWord: '', status: 'loaded',
      chinese: '公司。', words,
    }] : words, 'en')
    const list = nested ? panel.getByTestId('sidepanel-sentence-words') : panel.locator('body')
    const variants = list.getByTestId('sidepanel-card-subsidiary')
    const before = await position(panel)
    await clickInGloss(panel, 'subsidiary')
    if (above) {
      await expect(variants.nth(1)).toHaveAttribute('data-flash', 'true')
      await expect(variants.nth(0)).not.toHaveAttribute('data-flash')
    } else {
      await expect.poll(() => order(panel)).toEqual(['multinational', 'subsidiary', 'subsidiary', 'other', 'last'])
    }
    expect(await position(panel)).toEqual(before)
    await expect(variants.nth(1)).toBeInViewport()
    expect(await sentLookups(panel)).toEqual([])
  })
}

for (const [theme, nested] of [['light', true], ['dark', true], ['light', false], ['dark', false]] as const) {
  test(`${nested ? 'nested' : 'top-level'} bilingual word at narrow and wide widths in ${theme}`, async ({
    context,
    extensionId,
  }) => {
    await setPreference(context, theme)
    const sentence = {
        kind: 'sentence',
        id: 'sentence-bilingual',
        sentence: 'A great day.',
        clickedWord: '',
        status: 'loaded',
        chinese: '美好的一天',
        words: [
          card('great', {
            pronunciation: 'greɪt',
            loadCount: 7,
            contextStatus: 'loaded',
            contextChinese: '很棒的',
          }),
          card('great', {
            explanationLanguage: 'en',
            pronunciationUS: '/ɡreɪt/',
            loadCount: 17,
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
      }
    const panel = await openPanel(context, extensionId, [SOURCE, ...(nested ? [sentence] : sentence.words)])
    const list = nested ? panel.getByTestId('sidepanel-sentence-words') : panel.getByTestId('sidepanel-word-group-great')
    await expect
      .poll(() =>
        panel.locator('html').evaluate(el => el.classList.contains('dark'))
      )
      .toBe(theme === 'dark')
    for (const width of [320, 600]) {
      await panel.setViewportSize({ width, height: 700 })
      await expect(list.getByText('great', { exact: true })).toHaveCount(1)
      await expect(list.getByTitle('Looked up 17 times')).toHaveCount(1)
      await expect(list.getByTitle('Looked up 7 times')).toHaveCount(0)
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
          'noun 词',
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
          list.getByRole('button', { name: 'Play pronunciation' }),
          list.getByTitle('Looked up 17 times'),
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
    await expect(panel.getByText('excellent')).toHaveCount(0)
    await expect(panel.getByText('很棒的')).toBeVisible()
    expect(await sentLookups(panel)).toEqual([])
  })
}

test('Side Panel speaker plays deterministic fixture audio via worker fetch with word-only JSON and attribution', async ({
  context,
  extensionId,
}) => {
  const recording = fixturePronunciationRecording()
  await mockBackendFetch(context, { pronunciationRecording: recording })
  const mediaUrls = await stubWikimediaAudio(context)
  const tabId = await seedOwnerTab(context, extensionId, [SOURCE])

  const panel = await context.newPage()
  await panel.goto(
    `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
  )
  // Warm up the worker's anonymous learningAccess check before the 1.5s playback deadline.
  await panel.evaluate(() =>
    chrome.runtime.sendMessage({ type: 'learningAccess' })
  )
  const speaker = panel.getByTestId('sidepanel-play-pronunciation-multinational')
  await expect(speaker).toBeVisible()
  await speaker.click()

  const region = panel.getByTestId('pronunciation-attribution')
  await expect(region).toContainText('E2E Custom Credit')
  await expect(region.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute(
    'href',
    recording.licenseUrl
  )
  expect(mediaUrls).toContain(recording.url)
  const posts = await pronunciationPosts(context)
  expect(posts).toHaveLength(1)
  expect(posts[0].url).toContain('/api/anonymous/pronunciation/recording')
  expect(posts[0].body).toEqual({ word: 'multinational' })
})
