// Browser gate for Side Panel explanation language recovery:
// a failed word click shows the Explanations alert without sending a lookup,
// and a subsequent click after preferences recover clears the alert and runs
// the counted lookup once.
//
// Needs no sign-in: the sentence card is seeded and extension messages are
// answered at the panel's chrome.runtime.sendMessage boundary.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import {
  mockPanelMessages,
  sentPanelMessages,
  setPanelMessageReply,
  settledPanelMessages,
} from './panel-message-mock'

const SENTENCE = 'Cats chase mice quickly.'
const LOAD_ALERT =
  "Couldn't load the explanation language. Click a word to try again."

async function clickWordInSentence(panel: Page, word: string) {
  const { x, y } = await panel
    .getByTestId('sidepanel-sentence')
    .evaluate((el, target) => {
      const range = document.createRange()
      const text = el.firstChild as Text
      const offset = text.data.indexOf(target)
      range.setStart(text, offset)
      range.setEnd(text, offset + target.length)
      const box = range.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }, word)
  await panel.mouse.click(x, y)
}

test.describe('Side Panel explanation language recovery', () => {
  test('shows the Explanations alert on a failed word click and clears it on a successful retry', async ({
    context,
    extensionId,
  }) => {
    const owner = await context.newPage()
    await owner.goto(`chrome-extension://${extensionId}/popup.html`)
    const tabId = await owner.evaluate(async sentence => {
      const id = (await chrome.tabs.getCurrent())!.id!
      const key = `enx-panel-history:${id}`
      await chrome.storage.session.set({
        [key]: {
          entries: [
            {
              kind: 'sentence',
              id: 'recovery-sentence',
              sentence,
              clickedWord: '',
              status: 'loaded',
              chinese: '猫很快追老鼠。',
              chineseLanguage: 'zh-Hans',
              errorMessage: '',
              words: [],
            },
          ],
          cleared: null,
          nextToken: 0,
          claimedSentenceEventIds: [],
          claimedPageWordEventIds: [],
          clearGeneration: 0,
        },
      })
      return id
    }, SENTENCE)

    const panel = await context.newPage()
    await mockPanelMessages(panel, ['getOneWord', 'recordWordLookup'], {
      getPreferences: { success: false },
      getOneWord: {
        success: true,
        ecp: {
          Id: 'w-mice',
          English: 'mice',
          Chinese: 'n. 老鼠',
          Pronunciation: '',
          LoadCount: 1,
          ExplanationLanguage: 'zh-Hans',
        },
      },
      recordWordLookup: { success: true, queryCount: 2, known: false },
      translateWordInContext: {
        success: true,
        chinese: '老鼠',
        explanationLanguage: 'zh-Hans',
      },
    })

    await panel.setViewportSize({ width: 360, height: 500 })
    await panel.goto(
      `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
    )

    await expect(panel.getByTestId('sidepanel-sentence')).toHaveText(SENTENCE)
    await expect
      .poll(() => settledPanelMessages(panel))
      .toContain('getPreferences')
    await expect(
      panel.getByRole('group', { name: 'Explanation language' })
    ).toHaveCount(0)

    await clickWordInSentence(panel, 'mice')
    await expect(panel.getByRole('alert')).toHaveText(LOAD_ALERT)
    await expect(
      panel.getByRole('group', { name: 'Explanation language' })
    ).toHaveCount(0)
    expect(await sentPanelMessages(panel)).toEqual([])

    await setPanelMessageReply(panel, 'getPreferences', {
      success: true,
      data: {
        aiWordFallback: { value: null, effective: true, editable: true },
        aiWordFallbackNoticeAck: { value: null, effective: false, editable: true },
        explanationLanguage: { value: null, effective: 'zh-Hans', editable: true },
      },
    })

    await clickWordInSentence(panel, 'mice')
    await expect(panel.getByRole('alert')).toHaveCount(0)
    await expect(
      panel.getByRole('button', { name: 'Simplified Chinese' })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByTestId('sidepanel-card-mice')).toBeVisible()
    await expect(panel.getByTestId('sidepanel-card-mice')).toContainText('noun 老鼠')
    expect(await sentPanelMessages(panel)).toEqual([
      'getOneWord',
      'recordWordLookup',
    ])
  })
})
