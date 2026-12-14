// ADR-146 Decision 3: the popover's Translate sentence translates in the
// language the popover shows, not the saved preference. Sending the same
// sentence in the other language adds a second card and keeps the first.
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
const CHINESE = '译文'
const ENGLISH = 'An English restatement.'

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

// Clicks the word, switches its popover to `mark` and sends the sentence.
async function sendIn(page: Page, mark: '中' | 'EN') {
  const popover = await clickWord(page, 'companies', '#pairs')
  const name = mark === '中' ? 'Simplified Chinese' : 'English'
  const choice = popover.getByRole('button', { name })
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await popover.getByTestId('word-popover-sentence-translation').click()
}

test.describe('Translate sentence follows the popover language (ADR-146)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('a switch to 中 then EN adds a second card and keeps the first', async ({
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
    const panel = await openPanel(context, extensionId)

    await sendIn(page, '中')
    const cards = panel.locator('[data-testid^="sidepanel-sentence-entry-"]')
    await expect(cards).toHaveCount(1)
    await expect(panel.getByTestId('sidepanel-chinese')).toHaveText(CHINESE)

    await sendIn(page, 'EN')
    await expect(cards).toHaveCount(2)
    await expect(
      panel.getByTestId('sidepanel-chinese').filter({ hasText: CHINESE })
    ).toHaveCount(1)
    await expect(
      panel.getByTestId('sidepanel-chinese').filter({ hasText: ENGLISH })
    ).toHaveCount(1)
    await expect(panel.getByTestId('sidepanel-sentence').first()).toHaveText(
      ORIGINAL
    )

    const languages = (await translatePosts(context))
      .filter(p => new URL(p.url).pathname.startsWith('/api/translate/sentence'))
      .map(p => (p.body as { explanationLanguage?: string }).explanationLanguage)
    expect(languages).toEqual(['zh-Hans', 'en'])
  })
})
