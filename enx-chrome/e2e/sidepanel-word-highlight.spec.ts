// ADR-053: the Side Panel's sentence original carries the page's review-stage
// underlines, and a word looked up there is underlined on the page at once.
//
// Playwright can't drive Chrome's real side panel UI, so the panel runs as an
// ordinary extension tab at sidepanel.html?tabId=<page tab> -- the same URL
// openTabSidePanel() registers (ADR-050), reading the same per-tab keys.

import type { BrowserContext, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  clickWordAndWaitForPopup,
  enableLearningMode,
  getHighlightedWords,
  mockBackendFetch,
  openSidePanel,
  waitForContentScript,
} from './helpers'
import { forgetWord } from './seed'

const TEST_PAGE_PATH = '/test-page.html'

test('page and Side Panel underline both spellings of one review word', async ({
  page,
  context,
  extensionId,
  signedIn: _signedIn,
}) => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  await mockBackendFetch(context, {
    reviewWords: [['well-known', 1]],
    wordData: { Id: 'compound', Chinese: '众所周知' },
    explanationLanguage: 'zh-Hans',
  })
  const path = '/unicode-hyphens.html'
  await page.goto(path)
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page, { emptyReviewList: true })
  await expect
    .poll(async () => (await getHighlightedWords(page)).map(w => w.text).sort())
    .toEqual(['well-known', 'well-known', 'well‐known', 'well‑known'])

  const popover = await clickWord(page, 'known', '#nonbreaking-hyphen')
  await popover.getByTestId('word-popover-sentence-translation').click()
  const panel = await openSidePanel(context, extensionId, path)
  await expect(panel.getByTestId('sidepanel-sentence')).toContainText(
    'well‑known spelling alongside well-known'
  )
  await expect.poll(() => highlightTexts(panel)).toEqual({
    anchor: ['well‑known', 'well-known'],
    underlined: ['well‑known', 'well-known'],
  })
  expect(
    await page.evaluate(() =>
      Array.from(CSS.highlights.get('enx-clicked-word') ?? [], range =>
        range.toString()
      )
    )
  ).toEqual(['well‑known'])
})

// Text of every Range under each highlight name in `page`'s CSS.highlights.
async function highlightTexts(
  page: Page
): Promise<{ anchor: string[]; underlined: string[] }> {
  return await page.evaluate(() => {
    const registry = (
      CSS as unknown as { highlights: Iterable<[string, Iterable<Range>]> }
    ).highlights
    const anchor: string[] = []
    const underlined: string[] = []
    for (const [name, highlight] of registry) {
      for (const range of highlight) {
        if (name === 'enx-sp-anchor') anchor.push(range.toString())
        else if (name.startsWith('enx-hl-')) underlined.push(range.toString())
      }
    }
    return { anchor, underlined }
  })
}

// Selects `word` inside the panel's sentence original and fires the mouseup
// the panel resolves a lookup from (ADR-017).
async function selectWordInPanel(panel: Page, word: string) {
  await panel.evaluate(target => {
    const el = document.querySelector('[data-testid="sidepanel-sentence"]')!
    const node = el.firstChild as Text
    const start = node.data.indexOf(target)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + target.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  }, word)
}

// This spec talks to the real enx-api, whose fixture words are seeded in 中
// only. A user with no saved explanation language gets one inferred from the
// browser's Accept-Language (ADR-129), so on an English machine every lookup
// would ask for an English explanation the seed cannot answer. Save 中 first.
// The account is shared with other specs and runs, so the saved value it had
// (null: none) comes back for `restoreExplanationLanguage`.
async function saveExplanationLanguage(
  context: BrowserContext,
  id: string,
  language: string | null
): Promise<string | null> {
  const extensionPage = await context.newPage()
  try {
    await extensionPage.goto(`chrome-extension://${id}/popup.html`)
    const read = await extensionPage.evaluate(
      () =>
        chrome.runtime.sendMessage({ type: 'getPreferences' }) as Promise<{
          success?: boolean
          data?: { explanationLanguage?: { value: string | null } }
        }>
    )
    // A failed read must not read as "no saved language": teardown would
    // then reset the shared account to the default.
    expect(read, 'reading the saved explanation language').toMatchObject({
      success: true,
    })
    const previous = read.data?.explanationLanguage?.value ?? null
    const response = await extensionPage.evaluate(
      changes =>
        chrome.runtime.sendMessage({ type: 'updatePreferences', changes }),
      { explanationLanguage: language }
    )
    expect(response, 'saving the explanation language').toMatchObject({
      success: true,
    })
    return previous
  } finally {
    await extensionPage.close()
  }
}

test.describe('Side Panel word underlines (ADR-053)', () => {
  // ADR-121: a real Clerk session; skipped (not faked) without credentials.
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  let panel: Page
  let anchorWord: string
  // Undefined until the account's own value is read, so teardown restores
  // nothing it never changed.
  let priorLanguage: string | null | undefined

  test.beforeEach(async ({ page, context, extensionId, signedIn: _signedIn }) => {
    priorLanguage = undefined
    priorLanguage = await saveExplanationLanguage(
      context,
      extensionId,
      'zh-Hans'
    )
    await page.goto(TEST_PAGE_PATH, { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)

    // Open the sentence of the first underlined word in the panel. The real
    // side panel may or may not open; the pending sentence is stored either way.
    anchorWord = (await getHighlightedWords(page))[0].text
    await clickWordAndWaitForPopup(page, 0)
    await page
      .locator(
        '#enx-anchored-overlay [data-testid="word-popover-sentence-translation"]'
      )
      .click()

    panel = await openSidePanel(
      page.context(),
      extensionId,
      TEST_PAGE_PATH,
      null
    )
    await panel.getByTestId('sidepanel-sentence').waitFor()
  })

  // Runs after a failed test too.
  test.afterEach(async ({ context, extensionId }) => {
    if (priorLanguage === undefined) return
    await saveExplanationLanguage(context, extensionId, priorLanguage)
    priorLanguage = undefined
  })

  test('the sentence original is underlined like the page, with the anchor marked', async ({
    page,
  }) => {
    const sentence = await panel.getByTestId('sidepanel-sentence').innerText()
    const pageUnderlined = new Set(
      (await getHighlightedWords(page)).map(w => w.text.toLowerCase())
    )
    const expected = sentence
      .split(/[^A-Za-z-]+/)
      .filter(w => pageUnderlined.has(w.toLowerCase()))

    await expect
      .poll(async () => (await highlightTexts(panel)).underlined.sort())
      .toEqual(expect.arrayContaining(expected.sort()))
    expect(
      (await highlightTexts(panel)).anchor.map(w => w.toLowerCase())
    ).toContain(anchorWord.toLowerCase())
  })

  test('a word looked up in the panel is underlined on the page', async ({
    page,
    extensionId,
  }) => {
    const sentence = await panel.getByTestId('sidepanel-sentence').innerText()
    const word = sentence
      .split(/[^A-Za-z]+/)
      .find(w => w.length > 3 && w.toLowerCase() !== anchorWord.toLowerCase())
    expect(word, `a second word to look up in "${sentence}"`).toBeTruthy()

    // Every fixture word is seeded as looked up, so nothing on the page is
    // un-underlined. Un-look this one and reload so the page drops its
    // underline -- otherwise the assertion below would pass vacuously.
    forgetWord(word!)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
    await expect
      .poll(async () =>
        (await getHighlightedWords(page)).map(w => w.text.toLowerCase())
      )
      .not.toContain(word!.toLowerCase())

    await selectWordInPanel(panel, word!)

    await expect
      .poll(async () =>
        (await getHighlightedWords(page)).map(w => w.text.toLowerCase())
      )
      .toContain(word!.toLowerCase())
    expect((await highlightTexts(panel)).underlined).toContain(word)
  })

  test('marking a word known on the page drops its underline in the panel', async ({
    page,
  }) => {
    const anchorKey = anchorWord.toLowerCase()
    await expect
      .poll(async () =>
        (await highlightTexts(panel)).underlined.map(w => w.toLowerCase())
      )
      .toContain(anchorKey)

    // The anchor is still the page's first underlined word.
    await clickWordAndWaitForPopup(page, 0)
    await page
      .locator('#enx-anchored-overlay [data-testid="word-popover-mark-known"]')
      .click()

    await expect
      .poll(async () =>
        (await highlightTexts(panel)).underlined.map(w => w.toLowerCase())
      )
      .not.toContain(anchorKey)
  })
})
