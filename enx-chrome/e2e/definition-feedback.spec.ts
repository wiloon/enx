import type { BrowserContext, Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { setPreference } from './theme-preference'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import {
  clickWord,
  clickWordAndWaitForPopup,
  enableLearningMode,
  feedbackPosts,
  getHighlightedWords,
  mockBackendFetch,
  openOptions,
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

  for (const language of ['zh-Hans', 'en'] as const) {
    test(`header controls stay usable for ${language} at a narrow width`, async ({
      context,
      page,
      extensionId,
      signedIn: _signedIn,
    }) => {
      const theme = language === 'en' ? 'dark' : 'light'
      await setPreference(context, theme)
      await mockBackendFetch(context, {
        explanationLanguage: language,
        wordData: {
          Id: 'w-long',
          Chinese: 'n. 你好',
          Senses: [{ pos: 'n', gloss: 'A greeting.' }],
          LoadCount: 1,
          Known: false,
        },
      })
      if (language === 'en') {
        const options = await context.newPage()
        await openOptions(options, extensionId)
        const updated = await options.evaluate(() =>
          chrome.runtime.sendMessage({
            type: 'updatePreferences',
            changes: { explanationLanguageSwitch: false },
          })
        )
        expect(updated.success).toBe(true)
        await options.close()
      }
      await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
      const headword = 'pneumonoultramicroscopicsilicovolcanoconiosis'
      await page
        .locator('article p')
        .first()
        .evaluate((p, word) => {
          p.prepend(`${word} `)
        }, headword)
      await enableLearningMode(page, extensionId)
      await waitForContentScript(page)
      const popover = await clickWord(page, headword)
      // Constrain the available card width while keeping a desktop viewport.
      await popover.evaluate(el => {
        el.style.minWidth = '0'
        el.style.width = '240px'
      })
      await expect(popover).toHaveCSS('width', '240px')
      const header = popover.getByTestId('word-popover-header')
      const report = header.getByRole('button', { name: 'Report a problem' })
      const close = header.getByRole('button', { name: 'Close' })
      const switchGroup = header.getByRole('group', {
        name: 'Explanation language',
      })
      await expect(switchGroup).toHaveCount(language === 'en' ? 0 : 1)
      await expect(header.getByRole('heading')).toHaveText(headword)
      await expect(report).toBeVisible()
      await expect
        .poll(() => report.evaluate(el => !!el.closest('.dark')))
        .toBe(theme === 'dark')
      const headerBox = (await header.boundingBox())!
      const reportBox = (await report.boundingBox())!
      const closeBox = (await close.boundingBox())!
      for (const box of [
        reportBox,
        closeBox,
        (await header.getByRole('heading').boundingBox())!,
      ]) {
        expectInside(box, headerBox)
      }
      expect(reportBox.width).toBeGreaterThanOrEqual(28)
      expect(reportBox.height).toBeGreaterThanOrEqual(28)
      expect(closeBox.x).toBeGreaterThanOrEqual(
        reportBox.x + reportBox.width + 4
      )
      expect(closeBox.y).toBe(reportBox.y)
      const colour = (control: Locator) =>
        control.evaluate(el => getComputedStyle(el).color)
      expect(await colour(report)).toBe(await colour(close))
      await report.hover()
      await expect.poll(() => colour(report)).not.toBe(await colour(close))
      await page.mouse.down()
      await expect
        .poll(() => report.evaluate(el => getComputedStyle(el).backgroundColor))
        .not.toBe('rgba(0, 0, 0, 0)')
      await page.mouse.up()
      await expect(popover.getByTestId('definition-report-form')).toBeVisible()
      await popover.getByRole('button', { name: 'Back' }).click()
      await close.focus()
      await page.keyboard.press('Shift+Tab')
      await expect(report).toBeFocused()
      await expect(report).toHaveCSS('outline-style', 'solid')
      await page.keyboard.press('Enter')
      await expect(popover.getByTestId('definition-report-form')).toBeVisible()
    })
  }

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
