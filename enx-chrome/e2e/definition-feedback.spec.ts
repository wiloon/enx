import type { BrowserContext, Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import {
  clickWordAndWaitForPopup,
  enableLearningMode,
  feedbackPosts,
  getHighlightedWords,
  mockBackendFetch,
  waitForContentScript,
} from './helpers'

// ADR-076 Decision 9: report a definition problem from the word popover.

// jscpd:ignore-start (the mock and page setup every popover spec repeats)
async function prepareLookupPage({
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
}
// jscpd:ignore-end (the setup ends here)

type Box = { x: number; y: number; width: number; height: number }

function expectInside(inner: Box, outer: Box) {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x)
  expect(inner.y).toBeGreaterThanOrEqual(outer.y)
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width)
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height)
}

async function expectReachable(control: Locator, popover: Locator) {
  await control.scrollIntoViewIfNeeded()
  await expect(control).toBeInViewport({ ratio: 1 })
  expectInside((await control.boundingBox())!, (await popover.boundingBox())!)
}

async function expectReportFormReachable(popover: Locator, viewport: Box) {
  await popover.getByRole('button', { name: 'Report a problem' }).click()

  const url = popover.getByLabel('Page URL')
  await expect(url).toBeVisible()
  const popoverBox = (await popover.boundingBox())!
  expectInside(popoverBox, viewport)
  expect(popoverBox.height).toBeLessThanOrEqual(viewport.height * 0.6 + 1)

  await expectReachable(url, popover)
  const scrolled = await url.evaluate(input => {
    for (let el = input.parentElement; el; el = el.parentElement) {
      if (
        el.scrollTop > 0 &&
        /auto|scroll/.test(getComputedStyle(el).overflowY)
      ) {
        return true
      }
    }
    return false
  })
  expect(scrolled).toBe(true)
  await expectReachable(popover.getByRole('button', { name: 'Send' }), popover)
}

test.describe('Report a problem from the word popover', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  const shortViewport = { width: 1280, height: 280 }
  const viewportBox = { x: 0, y: 0, ...shortViewport }

  test('sends a definition report with the category, word, snapshot and URL', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await prepareLookupPage({ context, page, extensionId })
    await clickWordAndWaitForPopup(page)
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
    await page.setViewportSize(shortViewport)
    await prepareLookupPage({ context, page, extensionId })
    await clickWordAndWaitForPopup(page)
    await expectReportFormReachable(
      page.locator('#enx-anchored-overlay'),
      viewportBox
    )
  })

  test('keeps the report reachable above a near-bottom word in light theme', async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await page.setViewportSize(shortViewport)
    await page.emulateMedia({ colorScheme: 'light' })
    await prepareLookupPage({ context, page, extensionId })

    // Leave enough space above the article to scroll the word to the target.
    await page.addStyleTag({ content: 'article { margin-top: 100vh; }' })
    const [word] = await getHighlightedWords(page)
    await page.evaluate(
      offset => window.scrollBy(0, offset),
      word.y - (shortViewport.height - 40)
    )
    const [anchor] = await getHighlightedWords(page)
    const anchorTop = anchor.y - anchor.height / 2
    expect(anchorTop).toBeGreaterThanOrEqual(shortViewport.height - 80)
    expect(anchor.y + anchor.height / 2).toBeLessThanOrEqual(
      shortViewport.height
    )
    await page.mouse.click(anchor.x, anchor.y)

    const popover = page.locator('#enx-anchored-overlay')
    await expect(
      popover.getByRole('button', { name: 'Report a problem' })
    ).toBeVisible()
    const box = (await popover.boundingBox())!
    expectInside(box, viewportBox)
    expect(box.y + box.height).toBeLessThanOrEqual(anchorTop)

    await expectReportFormReachable(popover, viewportBox)
    const reportBox = (await popover.boundingBox())!
    expect(reportBox.y + reportBox.height).toBeLessThanOrEqual(anchorTop)
  })
})
