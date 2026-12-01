// ADR-103 Decision 5: hovering either side of a span pair in a Side Panel
// sentence card highlights its counterpart. Needs a real browser: the pointer
// is matched against drawn text, and the mark is a CSS highlight.
//
// Playwright can't drive Chrome's real side panel UI, so the panel runs as an
// ordinary extension tab at sidepanel.html?tabId=<page tab>.

import type { BrowserContext, Page } from '@playwright/test'
import { FIXTURE_ORIGIN, loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  translatePosts,
  waitForContentScript,
} from './helpers'

const PAGE_PATH = '/sentence-pairs.html'
const ORIGINAL =
  'He works as a consultant for multinational companies that pay him a very high salary.'

// `broken` has an excerpt the translation doesn't contain, so the whole pair
// is dropped although its original side is there.
const MODES = [
  {
    name: 'English restatement',
    language: 'en',
    translation:
      'He gives advice to big companies. They pay him a lot of money.',
    counterpart: 'big companies',
    salary: 'a lot of money',
    broken: 'an expert helper',
    unpaired: 'advice',
  },
  {
    name: 'Chinese translation',
    language: 'zh-Hans',
    translation: '他为跨国公司做顾问，这些公司付给他很高的薪水。',
    counterpart: '跨国公司',
    salary: '很高的薪水',
    broken: '专家',
    unpaired: '顾问',
  },
] as const

const PHRASE = 'multinational companies'
const SALARY = 'a very high salary'

const SENTENCE = 'sidepanel-sentence'
const TRANSLATION = 'sidepanel-chinese'
type Side = typeof SENTENCE | typeof TRANSLATION

// Opens the sentence from the article's sentence-end button (ADR-068): the
// plain sentence request.
async function sendFromSentenceEndButton(page: Page) {
  await page.bringToFront()
  const point = await page.locator('#pairs').evaluate(el => {
    const text = el.firstChild as Text
    const start = text.data.indexOf('works')
    const range = document.createRange()
    range.setStart(text, start)
    range.setEnd(text, start + 'works'.length)
    const box = range.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })
  await page.mouse.move(point.x, point.y)
  await page.locator('.enx-hover-sentence-translate-button').click()
}

// Looks `companies` up first, then sends its sentence from the popover: the
// card absorbs the word (the combined request) and washes it as its anchor.
async function sendWithLookedUpWord(page: Page) {
  const popover = await clickWord(page, 'companies', '#pairs')
  await popover.getByTestId('word-popover-sentence-translation').click()
}

const PATHS = [
  {
    name: 'plain card from the sentence-end button',
    send: sendFromSentenceEndButton,
    endpoint: '/api/translate/sentence',
    anchor: [] as string[],
  },
  {
    name: 'combined card with a looked-up word',
    send: sendWithLookedUpWord,
    endpoint: '/api/translate/sentence-with-words',
    anchor: ['companies'],
  },
]

async function openPanel(
  context: BrowserContext,
  extensionId: string
): Promise<Page> {
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extensionId}/popup.html`)
  const tabId = await panel.evaluate(
    async url => (await chrome.tabs.query({ url }))[0].id!,
    `${FIXTURE_ORIGIN}${PAGE_PATH}`
  )
  await panel.setViewportSize({ width: 360, height: 640 })
  await panel.goto(
    `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
  )
  return panel
}

// Client box of the first line of `text` inside the card paragraph `side`.
const boxOf = (panel: Page, side: Side, text: string) =>
  panel.getByTestId(side).evaluate((el, text) => {
    const node = el.firstChild as Text
    const start = node.data.indexOf(text)
    if (start < 0) throw new Error(`"${text}" is not in the paragraph`)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + text.length)
    const { left, right, top, bottom } = range.getClientRects()[0]
    return { left, right, y: (top + bottom) / 2 }
  }, text)

async function hover(panel: Page, side: Side, text: string) {
  await panel.bringToFront()
  const box = await boxOf(panel, side, text)
  await panel.mouse.move((box.left + box.right) / 2, box.y)
}

// What the pair highlight covers, and in which paragraph.
const pairMarks = (panel: Page) =>
  panel.evaluate(() =>
    [...(CSS.highlights.get('enx-sp-pair') ?? [])].map(range => {
      const { startContainer } = range as Range
      return {
        side: startContainer.parentElement!.dataset.testid,
        text: range.toString(),
      }
    })
  )

const otherMarks = (panel: Page) =>
  panel.evaluate(() => {
    const anchor: string[] = []
    const underlined: string[] = []
    for (const [name, highlight] of CSS.highlights) {
      for (const range of highlight) {
        if (name === 'enx-sp-anchor') anchor.push(range.toString())
        else if (name.startsWith('enx-hl-')) underlined.push(range.toString())
      }
    }
    return { anchor, underlined }
  })

test.describe('Side Panel sentence span pairs (ADR-103)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  for (const mode of MODES) {
    for (const path of PATHS) {
      test(`${mode.name}, ${path.name}: hovering either side marks the other`, async ({
        page,
        context,
        extensionId,
        signedIn: _signedIn,
      }) => {
        await mockBackendFetch(context, {
          wordData: {
            Id: 'w-stub',
            LoadCount: 3,
            Known: false,
            ...(mode.language === 'en'
              ? {
                  ExplanationLanguage: 'en',
                  Senses: [{ pos: 'noun', gloss: 'a business' }],
                }
              : {}),
          },
          reviewWords: [
            ['multinational', 3],
            ['companies', 3],
            ['salary', 3],
          ],
          explanationLanguage: mode.language,
          sentenceReply: {
            chinese: mode.translation,
            explanationLanguage: mode.language,
            pairs: [
              { original: PHRASE, translation: mode.counterpart },
              { original: SALARY, translation: mode.salary },
              { original: 'consultant', translation: mode.broken },
            ],
          },
        })
        await page.goto(PAGE_PATH, { waitUntil: 'domcontentloaded' })
        await enableLearningMode(page, extensionId)
        await waitForContentScript(page)

        const panel = await openPanel(context, extensionId)
        await path.send(page)

        await expect(panel.getByTestId(SENTENCE)).toHaveText(ORIGINAL)
        await expect(panel.getByTestId(TRANSLATION)).toHaveText(
          mode.translation
        )
        expect(
          (await translatePosts(context)).map(p => new URL(p.url).pathname)
        ).toEqual([path.endpoint])

        const marksCounterpart = [{ side: TRANSLATION, text: mode.counterpart }]

        await hover(panel, SENTENCE, PHRASE)
        await expect.poll(() => pairMarks(panel)).toEqual(marksCounterpart)
        // The other marks stay registered where the pair mark meets them.
        await expect
          .poll(async () => (await otherMarks(panel)).underlined)
          .toEqual(expect.arrayContaining(['multinational', 'companies']))
        expect((await otherMarks(panel)).anchor).toEqual(path.anchor)

        await hover(panel, TRANSLATION, mode.counterpart)
        await expect
          .poll(() => pairMarks(panel))
          .toEqual([{ side: SENTENCE, text: PHRASE }])
        // Reverse hover puts the pair mark on the original, over the same
        // review underlines the forward hover left registered.
        await expect
          .poll(async () => (await otherMarks(panel)).underlined)
          .toEqual(expect.arrayContaining(['multinational', 'companies']))
        expect((await otherMarks(panel)).anchor).toEqual(path.anchor)

        await hover(panel, TRANSLATION, mode.unpaired)
        await expect.poll(() => pairMarks(panel)).toEqual([])

        // The surviving side of a pair with missing text clears the mark.
        await hover(panel, SENTENCE, PHRASE)
        await expect.poll(() => pairMarks(panel)).toEqual(marksCounterpart)
        await hover(panel, SENTENCE, 'consultant')
        await expect.poll(() => pairMarks(panel)).toEqual([])

        // So does leaving the paragraph.
        await hover(panel, SENTENCE, PHRASE)
        await expect.poll(() => pairMarks(panel)).toEqual(marksCounterpart)
        await panel.mouse.move(1, 1)
        await expect.poll(() => pairMarks(panel)).toEqual([])

        // Wrap the sentence so scrolling brings "that pay him" under the
        // stationary pointer while it stays inside the same paragraph.
        const sentence = await panel.getByTestId(SENTENCE).elementHandle()
        await sentence.evaluate(el => {
          el.style.fontFamily = 'monospace'
          el.style.width = '25ch'
          document.body.style.minHeight = '2000px'
        })
        const unpairedText = 'that pay him'
        const paired = await boxOf(panel, SENTENCE, PHRASE)
        const unpaired = await boxOf(panel, SENTENCE, unpairedText)
        const left = Math.max(paired.left, unpaired.left)
        const right = Math.min(paired.right, unpaired.right)
        expect(right).toBeGreaterThan(left)
        expect(unpaired.y).toBeGreaterThan(paired.y)
        const pointer = { x: (left + right) / 2, y: paired.y }
        await panel.mouse.move(pointer.x, pointer.y)
        await expect.poll(() => pairMarks(panel)).toEqual(marksCounterpart)
        await panel.evaluate(dy => window.scrollBy(0, dy), unpaired.y - paired.y)
        expect(
          await sentence.evaluate(
            (el, { x, y }) => document.elementFromPoint(x, y) === el,
            pointer
          )
        ).toBe(true)
        expect((await boxOf(panel, SENTENCE, unpairedText)).y).toBeCloseTo(
          pointer.y,
          0
        )
        await expect.poll(() => pairMarks(panel)).toEqual([])
        await sentence.evaluate(el => {
          window.scrollTo(0, 0)
          el.style.fontFamily = ''
          el.style.width = ''
          document.body.style.minHeight = ''
        })

        // A real drag across paired text still selects and looks it up.
        const word = await boxOf(panel, SENTENCE, 'salary')
        await panel.mouse.move(word.left + 1, word.y)
        await panel.mouse.down()
        await panel.mouse.move(word.right - 1, word.y, { steps: 5 })
        await panel.mouse.up()
        expect(
          await panel.evaluate(() => window.getSelection()!.toString())
        ).toBe('salary')
        await expect(panel.getByTestId('sidepanel-card-salary')).toBeVisible()
      })
    }
  }
})
