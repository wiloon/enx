import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  activeSentenceText,
  afterNextFrames,
  clickWord,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  translatePosts,
  waitForContentScript,
  wordLookupPosts,
} from './helpers'

const cases = [
  {
    path: '/sentence-pairs.html',
    selector: '#pairs',
    word: 'companies',
    paginated: false,
  },
  {
    path: '/tomeshelf-paginated.html?restored&sentence-marks',
    selector: '#tomeshelf-content',
    word: 'heron',
    paginated: true,
  },
]

for (const { path, selector, word, paginated } of cases) {
  test(`Locate from history in ${path}`, async ({
    page,
    context,
    extensionId,
    signedIn: _signedIn,
  }) => {
    test.skip(!loginAvailable, LOGIN_SKIP_REASON)
    await mockBackendFetch(context, { reviewWords: [[word, 1]] })
    await page.goto(path)
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
    const panel = await openSidePanel(context, extensionId, path)
    await page.bringToFront()
    const popover = await clickWord(page, word, selector)
    await popover.getByTestId('word-popover-sentence-translation').click()
    const sentence = await activeSentenceText(page)
    await expect(panel.getByTestId('sidepanel-sentence')).toBeVisible()
    await expect(panel.getByTestId('sidepanel-chinese')).toBeVisible()
    await page.keyboard.press('Escape')
    const mark = () =>
      page.evaluate(() => CSS.highlights.has('enx-active-sentence'))
    await expect.poll(mark).toBe(false)
    if (paginated) {
      await page.locator(selector).evaluate(article => {
        document.querySelector<HTMLElement>('#clip')!.style.width = '240px'
        article.scrollLeft = 0
      })
      await afterNextFrames(page)
      await page.locator(selector).evaluate(article => {
        article.addEventListener(
          'scroll',
          () => {
            const paragraph = article.querySelector('p')!
            paragraph.replaceChildren(
              ...Array.from(paragraph.childNodes, node => node.cloneNode(true))
            )
          },
          { once: true }
        )
      })
    }
    const translations = await translatePosts(context)
    const lookups = await wordLookupPosts(context)
    const locate = panel.getByRole('button', { name: 'Locate in article' })
    await locate.click()
    await page.bringToFront()
    expect(await activeSentenceText(page)).toBe(sentence)
    if (paginated) {
      expect(
        await page.locator(selector).evaluate(article => article.scrollLeft)
      ).toBeGreaterThan(0)
    }
    await expect
      .poll(() =>
        page.evaluate(() => {
          const range = [
            ...CSS.highlights.get('enx-active-sentence')!,
          ][0] as Range
          const rect = range.getBoundingClientRect()
          return (
            range.startContainer.isConnected &&
            rect.bottom > 0 &&
            rect.top < innerHeight &&
            rect.right > 0 &&
            rect.left < innerWidth
          )
        })
      )
      .toBe(true)
    expect(await translatePosts(context)).toEqual(translations)
    expect(await wordLookupPosts(context)).toEqual(lookups)
    await page.bringToFront()
    await page.keyboard.press('Escape')
    await expect.poll(mark).toBe(false)
    if (paginated) {
      const article = page.locator(selector)
      await article.evaluate(el => {
        el.scrollLeft = 0
        document.body.style.minHeight = '1800px'
        ;(el.parentElement!.parentElement as HTMLElement).style.marginTop =
          '900px'
        window.scrollTo(0, 37)
      })
      await afterNextFrames(page)
      await article.evaluate(el => {
        el.addEventListener(
          'scroll',
          () => {
            const sentence = el.querySelector('p > span')!
            sentence.textContent = 'The eagle flies.'
          },
          { once: true }
        )
      })
      await locate.click()
      await page.bringToFront()
      await expect(panel.getByRole('status')).toHaveText(
        'Sentence location unavailable.'
      )
      await expect
        .poll(() => article.evaluate(el => [el.scrollLeft, window.scrollY]))
        .toEqual([0, 37])
      await expect.poll(mark).toBe(false)
    }
    await page.reload()
    await enableLearningMode(page, extensionId)
    await locate.click()
    await expect(locate).toBeEnabled()
    await expect(panel.getByRole('status')).toHaveText(
      'Sentence location unavailable.'
    )
    await expect.poll(mark).toBe(false)
  })
}
