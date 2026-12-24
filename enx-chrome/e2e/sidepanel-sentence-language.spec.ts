// ADR-146 Decision 3: the popover's Translate sentence translates in the
// language the popover shows, not the saved preference. Sending the same
// sentence in the other language adds a second card and keeps the first.
//
// Playwright can't drive Chrome's real side panel UI, so the panel runs as an
// ordinary extension tab at sidepanel.html?tabId=<page tab>.

import type { Locator, Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  dictionaryReads,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  translatePosts,
  waitForContentScript,
  wordLookupPosts,
} from './helpers'

const PAGE_PATH = '/sentence-pairs.html'
const ORIGINAL =
  'He works as a consultant for multinational companies that pay him a very high salary.'
const CHINESE = '译文'
const ENGLISH = 'An English restatement.'

async function openArticle(page: Page, extensionId: string) {
  await mockBackendFetch(page.context(), {
    wordData: { Id: 'w-stub', LoadCount: 3, Known: false, Senses: [{ pos: 'noun', gloss: 'business organizations' }] },
    reviewWords: [['companies', 3]],
    explanationLanguage: 'en',
  })
  await page.goto(PAGE_PATH, { waitUntil: 'domcontentloaded' })
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page)
}

async function chooseLanguage(
  popover: Locator,
  name: 'Simplified Chinese' | 'English'
) {
  const choice = popover.getByRole('button', { name, exact: true })
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
}

// Clicks the word, switches its popover to `mark` and sends the sentence.
async function sendIn(page: Page, mark: '中' | 'EN') {
  const popover = await clickWord(page, 'companies', '#pairs')
  await chooseLanguage(
    popover,
    mark === '中' ? 'Simplified Chinese' : 'English'
  )
  await popover.getByTestId('word-popover-sentence-translation').click()
}

test.describe('Translate sentence follows the popover language (ADR-146)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  for (const first of ['English', 'Simplified Chinese'] as const) {
    test(`page lookup and re-read group ${first} with the other language`, async ({ page, context, extensionId, signedIn: _signedIn }) => {
      await openArticle(page, extensionId)
      const panel = await openSidePanel(context, extensionId, PAGE_PATH)
      const second = first === 'English' ? 'Simplified Chinese' : 'English'
      await chooseLanguage(panel.getByRole('group', { name: 'Explanation language' }), first)
      const popover = await clickWord(page, 'companies', '#pairs')
      await expect(panel.getByText('History · 1')).toBeVisible()
      await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
      await chooseLanguage(popover, second)
      const group = panel.getByTestId('sidepanel-word-group-companies')
      await expect(group.getByTestId('sidepanel-card-companies')).toHaveCount(2)
      await expect(group.getByText('companies', { exact: true })).toHaveCount(1)
      await expect(group.getByText('business organizations', { exact: true })).toBeVisible()
      await expect(group.getByText('存根', { exact: true })).toBeVisible()
      await expect(panel.getByText('History · 1')).toBeVisible()
      expect(await wordLookupPosts(context)).toHaveLength(1)
      await popover.getByTestId('word-popover-close').click()
      await group.getByRole('button', { name: `Remove companies (${first === 'English' ? 'EN' : '中'})` }).click()
      await expect(panel.getByTestId('sidepanel-card-companies')).toHaveCount(1)
      await chooseLanguage(panel.getByRole('group', { name: 'Explanation language' }), first)
      expect(await wordLookupPosts(context)).toHaveLength(1)
      await clickWord(page, 'companies', '#pairs')
      await expect(group.getByTestId('sidepanel-card-companies')).toHaveCount(2)
      await expect.poll(() => wordLookupPosts(context)).toHaveLength(2)
    })
  }

  test('reopening with switching off restores the saved language and preserves card actions', async ({
    page,
    context,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openArticle(page, extensionId)
    let panel = await openSidePanel(context, extensionId, PAGE_PATH)

    const chinesePopover = await clickWord(page, 'companies', '#pairs')
    await chinesePopover.getByRole('button', { name: 'Simplified Chinese' }).click()
    await chinesePopover.getByRole('button', { name: 'Always explain in Chinese' }).click()
    await expect(chinesePopover.getByTestId('word-popover-save-language')).toHaveCount(0)
    await page.keyboard.press('Escape')

    await sendIn(page, 'EN')
    await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(ORIGINAL)
    await expect(panel.getByTestId('sidepanel-chinese')).toHaveText(ENGLISH)

    const group = { name: 'Explanation language' }
    await expect(panel.getByTestId('sidepanel-language-note')).toBeVisible()
    const withSwitch = await clickWord(page, 'companies', '#pairs')
    await expect(withSwitch.getByRole('button', { name: 'Always explain in English' })).toBeVisible()

    const updated = await panel.evaluate(() => chrome.runtime.sendMessage({
      type: 'updatePreferences',
      changes: { explanationLanguageSwitch: false },
    }))
    expect(updated.success).toBe(true)
    await panel.close()
    panel = await openSidePanel(context, extensionId, PAGE_PATH)
    await expect(panel.getByRole('group', group)).toHaveCount(0)
    await expect(panel.getByTestId('sidepanel-language-note')).toHaveCount(0)
    await expect(withSwitch.getByRole('group', group)).toHaveCount(0)
    await expect(withSwitch.getByTestId('word-popover-save-language')).toHaveCount(0)
    await expect(panel.getByText(ENGLISH, { exact: true })).toBeVisible()

    // ADR-159: an explicit word lookup uses the saved language when switching is off.
    const englishCard = panel.locator('[data-testid^="sidepanel-sentence-entry-"]')
      .filter({ hasText: ENGLISH })
    await englishCard.getByTestId('sidepanel-sentence').evaluate(el => {
      const text = el.firstChild!
      const word = 'consultant'
      const start = text.textContent!.indexOf(word)
      window.getSelection()!.setBaseAndExtent(text, start, text, start + word.length)
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await expect.poll(async () => (await translatePosts(context))
      .filter(post => new URL(post.url).pathname.endsWith('/word-in-context'))
      .map(post => post.body)).toContainEqual(expect.objectContaining({
        word: 'consultant',
        explanationLanguage: 'zh-Hans',
      }))
    await expect(englishCard.getByTestId('sidepanel-chinese')).toHaveText(ENGLISH)

    // The same sentence in the saved language gets its own card.
    await withSwitch.getByTestId('word-popover-close').click()
    const next = await clickWord(page, 'companies', '#pairs')
    await next.getByTestId('word-popover-sentence-translation').click()
    await expect(panel.getByText(CHINESE, { exact: true })).toBeVisible()
    await expect(panel.getByText(ENGLISH, { exact: true })).toBeVisible()

    await page.reload({ waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
    const reloaded = await clickWord(page, 'companies', '#pairs')
    await expect(reloaded.getByRole('group', group)).toHaveCount(0)

    const languages = (await translatePosts(context))
      .filter(p => new URL(p.url).pathname.startsWith('/api/translate/sentence'))
      .map(p => (p.body as { explanationLanguage?: string }).explanationLanguage)
    expect(languages).toEqual(['en', 'zh-Hans'])
  })
})

// Use native mouse events so the content script handles mouseup and the
// following click as it does on an article.
async function dragSelection(page: Page, raw: string, paragraphText = raw) {
  await page.bringToFront()
  const paragraph = page.locator('#selection-sample')
  await paragraph.evaluate((element, sample) => {
    element.textContent = sample
  }, paragraphText)
  await paragraph.scrollIntoViewIfNeeded()
  const [start, end] = await paragraph.evaluate((element, selection) => {
    const node = element.firstChild!
    const start = node.textContent!.indexOf(selection)
    return [start, start + selection.length].map(offset => {
      const caret = document.createRange()
      caret.setStart(node, offset)
      caret.collapse(true)
      const box = caret.getBoundingClientRect()
      return { x: box.x, y: box.top + box.height / 2 }
    })
  }, raw)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 8 })
  await page.mouse.up()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(raw)
}

async function translateSelection(
  page: Page,
  raw: string,
  paragraphText = raw
) {
  await dragSelection(page, raw, paragraphText)
  const translate = page.getByRole('button', { name: 'Translate selection' })
  await expect(translate).toBeVisible()
  expect(await translatePosts(page.context())).toEqual([])
  await translate.click()
}

async function expectTranslationPost(
  page: Page,
  endpoint: string,
  body: Record<string, unknown>
) {
  const posts = await translatePosts(page.context())
  expect(posts.map(post => new URL(post.url).pathname)).toEqual([endpoint])
  expect(posts[0].body).toMatchObject(body)
}

test.describe('Article drag selection', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test.beforeEach(async ({ page, extensionId, signedIn: _signedIn }) => {
    await openArticle(page, extensionId)
    // The existing English article enables learning mode under today's gate.
    await page.locator('#pairs').evaluate(element => {
      const paragraph = document.createElement('p')
      paragraph.id = 'selection-sample'
      paragraph.style.whiteSpace = 'break-spaces'
      paragraph.style.overflowWrap = 'anywhere'
      // Keep both drag endpoints in the viewport even for unspaced Chinese.
      paragraph.style.fontSize = '14px'
      element.after(paragraph)
    })
  })

  for (const { name, source, absorb } of [
    { name: 'unpunctuated Chinese', source: '请翻译这段没有标点的中文' },
    { name: 'short English-heavy mixed text', source: 'we review API 接口' },
    {
      name: 'long mixed text with a looked-up word',
      source: 'companies use this 接口 ' + '翻译'.repeat(250) + '𠀀',
      absorb: 'companies',
    },
  ]) {
    test(`translates ${name} in the current explanation language`, async ({
      page,
      context,
      extensionId,
    }) => {
      const panel = await openSidePanel(context, extensionId, PAGE_PATH)
      const popover = await clickWord(page, 'consultant', '#pairs')
      await chooseLanguage(popover, 'Simplified Chinese')
      await popover.getByTestId('word-popover-close').click()
      if (absorb) {
        const lookedUp = await clickWord(page, absorb, '#pairs')
        await expect(
          panel.getByTestId(`sidepanel-card-${absorb}`)
        ).toBeVisible()
        await lookedUp.getByTestId('word-popover-close').click()
      }

      await translateSelection(page, ` ${source} `)
      await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(source)
      await expect(panel.getByTestId('sidepanel-chinese')).toHaveText(CHINESE)
      const endpoint = absorb
        ? '/api/translate/sentence-with-words'
        : '/api/translate/sentence'
      await expectTranslationPost(page, endpoint, {
        sentence: source,
        explanationLanguage: 'zh-Hans',
        ...(absorb
          ? { words: [expect.objectContaining({ word: absorb })] }
          : {}),
      })
      if (absorb) {
        const nested = panel
          .getByTestId('sidepanel-sentence-words')
          .getByTestId(`sidepanel-card-${absorb}`)
        await expect(
          nested.getByText(`${absorb}义`, { exact: true })
        ).toBeVisible()
      }
    })
  }

  const boundaries = [
    { name: 'English', prefix: 'word '.repeat(199) + 'word', suffix: '!' },
    {
      name: 'unspaced Chinese',
      prefix: '翻译'.repeat(499) + '文',
      suffix: '字',
    },
    {
      name: 'mixed text ending in API',
      prefix: '接口'.repeat(497) + '𠀀',
      suffix: ', API',
    },
  ]

  for (const { name, prefix, suffix } of boundaries) {
    test(`translates exactly 1000 code points of ${name}`, async ({
      page,
      context,
      extensionId,
    }) => {
      const source = prefix + suffix
      const panel = await openSidePanel(context, extensionId, PAGE_PATH)
      await translateSelection(page, ` ${source} `)
      await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(source)
      await expectTranslationPost(page, '/api/translate/sentence', {
        sentence: source,
      })
    })

    test(`rejects 1001 code points of ${name}`, async ({
      page,
      context,
      extensionId,
    }) => {
      const panel = await openSidePanel(context, extensionId, PAGE_PATH)
      const reads = await dictionaryReads(context)
      const lookups = await wordLookupPosts(context)
      await dragSelection(page, ` ${prefix + prefix[0] + suffix} `)
      await expect(
        page.getByTestId('word-popover-sentence-panel-hint')
      ).toHaveText(
        'Selection is too long. Narrow it down (at most 1000 characters).'
      )
      await expect(
        page.getByRole('button', { name: 'Translate selection' })
      ).toHaveCount(0)
      await expect(panel.getByTestId('sidepanel-sentence')).toHaveCount(0)
      expect(await dictionaryReads(context)).toEqual(reads)
      expect(await wordLookupPosts(context)).toEqual(lookups)
      expect(await translatePosts(context)).toEqual([])
    })
  }

  test('translates more than 80 English words within the character limit', async ({
    page,
    context,
    extensionId,
  }) => {
    const source = 'we '.repeat(80) + 'go'
    const panel = await openSidePanel(context, extensionId, PAGE_PATH)
    await translateSelection(page, source)
    await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(source)
    await expectTranslationPost(page, '/api/translate/sentence', {
      sentence: source,
    })
  })

  test('opens the dictionary for a single English word', async ({
    page,
    context,
  }) => {
    await dragSelection(page, 'consultant')
    await expect(
      page.getByTestId('word-popover-header').getByRole('heading')
    ).toHaveText('consultant')
    await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
    expect(await translatePosts(context)).toEqual([])
  })

  test('opens the contextual result for a short English phrase', async ({
    page,
    context,
    extensionId,
  }) => {
    const phrase = 'a very high salary'
    const panel = await openSidePanel(context, extensionId, PAGE_PATH)
    await translateSelection(page, phrase, `They pay ${phrase} every year.`)
    const card = panel.getByTestId(`sidepanel-card-${phrase}`)
    await expect(card.getByText(phrase, { exact: true })).toBeVisible()
    await expect(card.getByText('语境', { exact: true })).toBeVisible()
    await expectTranslationPost(page, '/api/translate/word-in-context', {
      word: phrase,
    })
  })
})
