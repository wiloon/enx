// ADR-146 Decision 3: the popover's Translate sentence translates in the
// language the popover shows, not the saved preference. Sending the same
// sentence in the other language adds a second card and keeps the first.
//
// Playwright can't drive Chrome's real side panel UI, so the panel runs as an
// ordinary extension tab at sidepanel.html?tabId=<page tab>.

import type { Page } from '@playwright/test'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  translatePosts,
  waitForContentScript,
} from './helpers'

const PAGE_PATH = '/sentence-pairs.html'
const ORIGINAL =
  'He works as a consultant for multinational companies that pay him a very high salary.'
const CHINESE = '译文'
const ENGLISH = 'An English restatement.'

// Clicks the word, switches its popover to `mark` and sends the sentence.
async function sendIn(page: Page, mark: '中' | 'EN') {
  const popover = await clickWord(page, 'companies', '#pairs')
  const name = mark === '中' ? 'Simplified Chinese' : 'English'
  const choice = popover.getByRole('button', { name, exact: true })
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await popover.getByTestId('word-popover-sentence-translation').click()
}

test.describe('Translate sentence follows the popover language (ADR-146)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('reopening with switching off restores the saved language and preserves card actions', async ({
    page,
    context,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, {
      wordData: { Id: 'w-stub', LoadCount: 3, Known: false },
      reviewWords: [['companies', 3]],
      explanationLanguage: 'en',
    })
    await page.goto(PAGE_PATH, { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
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

    // An action on the existing English sentence still sends English.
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
        explanationLanguage: 'en',
      }))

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
