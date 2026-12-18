import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  activeSentenceText,
  clickWordAndWaitForPopup,
  enableLearningMode,
  getHighlightedWords,
  mockBackendFetch,
  openSidePanel,
  waitForContentScript,
} from './helpers'

const READING_PATH = '/test-page.html'

test('panel presses dismiss only the bound tab while preserving the reading position', async ({
  page,
  context,
  extensionId,
  signedIn: _signedIn,
}) => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  await mockBackendFetch(context, { explanationLanguage: 'zh-Hans' })
  // Force the native open to fail, while leaving the real pending-sentence
  // storage and tab messaging paths intact.
  const [worker] = context.serviceWorkers()
  await worker.evaluate(() => {
    chrome.sidePanel.open = async () => {
      throw new Error('Native side panel unavailable in this fixture')
    }
  })

  const other = await context.newPage()
  await other.goto(READING_PATH + '?other')
  await enableLearningMode(other, extensionId)
  await waitForContentScript(other)
  await clickWordAndWaitForPopup(other)

  await page.goto(READING_PATH)
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page)
  const panel = await openSidePanel(context, extensionId, READING_PATH, null)
  const popup = page.locator('#enx-anchored-overlay')
  await page.bringToFront()
  await clickWordAndWaitForPopup(page)

  await panel.bringToFront()
  // The panel's document margin is blank, outside all cards and controls.
  await panel.mouse.click(1, 1)
  await expect(popup).toHaveCount(0)
  await expect(other.locator('#enx-anchored-overlay')).toBeVisible()

  await page.bringToFront()
  await clickWordAndWaitForPopup(page)
  await popup.getByTestId('word-popover-sentence-translation').click()
  await expect(
    popup.getByTestId('word-popover-sentence-panel-hint')
  ).toBeVisible()
  const sentence = await activeSentenceText(page)
  const marks = () =>
    page.evaluate(() => {
      const registry = (
        CSS as unknown as { highlights: Map<string, Iterable<Range>> }
      ).highlights
      return [...(registry.get('enx-clicked-word') ?? [])].map(range =>
        range.toString()
      )
    })
  const anchor = await marks()
  expect(anchor).toHaveLength(1)
  const review = (await getHighlightedWords(page)).map(word => word.text)
  expect(review.length).toBeGreaterThan(0)

  const original = panel.getByTestId('sidepanel-sentence')
  await expect(original).toHaveText(sentence)
  await panel.bringToFront()
  const box = await original.boundingBox()
  expect(box).toBeTruthy()
  await panel.mouse.move(box!.x + 4, box!.y + 8)
  await panel.mouse.down()
  await expect(popup).toHaveCount(0)
  await panel.mouse.up()
  expect(await activeSentenceText(page)).toBe(sentence)
  expect(await marks()).toEqual(anchor)
  expect((await getHighlightedWords(page)).map(word => word.text)).toEqual(
    review
  )
  await expect(other.locator('#enx-anchored-overlay')).toBeVisible()

  await page.bringToFront()
  await page.keyboard.press('a')
  await expect.poll(marks).toEqual([])
  expect(
    await page.evaluate(
      () =>
        !(
          CSS as unknown as { highlights: Map<string, unknown> }
        ).highlights.has('enx-active-sentence')
    )
  ).toBe(true)
  await clickWordAndWaitForPopup(page)
})
