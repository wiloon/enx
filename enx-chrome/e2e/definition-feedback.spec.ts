import { expect, test } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import {
  clickWordAndWaitForPopup,
  enableLearningMode,
  feedbackPosts,
  mockBackendFetch,
  waitForContentScript,
} from './helpers'

// ADR-076 Decision 9: report a definition problem from the word popover.

test.describe('Report a problem from the word popover', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('sends a definition report with the category, word, snapshot and URL', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await mockBackendFetch(context, {
      wordData: {
        Id: 'w-hello',
        English: 'hello',
        Chinese: 'int. 你好',
        Pronunciation: '',
        Origin: 'ecdict',
        LoadCount: 1,
        Known: false,
      },
    })
    // jscpd:ignore-start (the page setup every popover spec repeats)
    await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)

    await clickWordAndWaitForPopup(page, 0)
    // jscpd:ignore-end (the setup ends here)
    const popover = page.locator('#enx-anchored-overlay')
    await popover.getByRole('button', { name: 'Report a problem' }).click()
    await popover.getByLabel('The meaning is wrong or missing').check()
    await popover.getByRole('button', { name: 'Send' }).click()

    await expect(popover.getByRole('status')).toHaveText(
      'Thanks — feedback sent'
    )
    const shownWord = (await popover.locator('h3').innerText()).trim()
    const [post] = (await feedbackPosts(context)) as Record<string, unknown>[]
    expect(post).toMatchObject({
      kind: 'definition',
      text: '',
      details: {
        word: shownWord,
        definition: 'int. 你好',
        category: 'wrong_meaning',
      },
    })
    expect(String(post.url)).toContain('/test-page.html')
    expect(post).not.toHaveProperty('sentence')
    expect(post.details).not.toHaveProperty('sentence')
  })
})
