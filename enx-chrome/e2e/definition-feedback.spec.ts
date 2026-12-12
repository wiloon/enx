import type { BrowserContext, Page } from '@playwright/test'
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

// jscpd:ignore-start (the mock and page setup every popover spec repeats)
async function openWordPopover({
  context,
  page,
  extensionId,
}: {
  context: BrowserContext
  page: Page
  extensionId: string
}) {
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
  await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
  await enableLearningMode(page, extensionId)
  await page.bringToFront()
  await waitForContentScript(page)

  await clickWordAndWaitForPopup(page, 0)
}
// jscpd:ignore-end (the setup ends here)

test.describe('Report a problem from the word popover', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('sends a definition report with the category, word, snapshot and URL', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openWordPopover({ context, page, extensionId })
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

  test('keeps the form reachable in a short viewport, with Send in view', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await page.setViewportSize({ width: 1280, height: 280 })
    await openWordPopover({ context, page, extensionId })
    const popover = page.locator('#enx-anchored-overlay')
    await popover.getByRole('button', { name: 'Report a problem' }).click()

    const viewport = page.viewportSize()!
    const send = await popover
      .getByRole('button', { name: 'Send' })
      .evaluate(node => node.getBoundingClientRect().toJSON())
    expect(send.top).toBeGreaterThanOrEqual(0)
    expect(send.bottom).toBeLessThanOrEqual(viewport.height)
    // The form scrolls inside the popover: the last field comes into view.
    const url = popover.getByLabel('Page URL')
    await url.scrollIntoViewIfNeeded()
    await expect(url).toBeInViewport({ ratio: 1 })
    const popoverBox = (await popover.boundingBox())!
    expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(
      viewport.height
    )
  })
})
