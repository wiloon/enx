import { ok } from 'node:assert/strict'
import { FIXTURE_ORIGIN, loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  activeSentenceText,
  afterNextFrames,
  clickWord,
  dictionaryReads,
  enableLearningMode,
  mockBackendFetch,
  openSidePanel,
  readingPositionPuts,
  readLegacyBook,
  seedLegacyPosition,
  translatePosts,
  waitForContentScript,
  wordLookupPosts,
} from './helpers'

const cases: Array<{
  path: string
  selector: string
  word: string
  paginated: boolean
  spread?: 'same' | 'cross'
}> = [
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
  ...(['same', 'cross'] as const).map(spread => ({
    path: `/tomeshelf-paginated.html?restored&sentence-marks&locate-v1=${spread}`,
    selector: '#tomeshelf-content',
    word: 'heron',
    paginated: true,
    spread,
  })),
]

for (const { path, selector, word, paginated, spread } of cases) {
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
    const bookKey = paginated
      ? `${FIXTURE_ORIGIN}/?enx-tomeshelf-book=pagination-fixture`
      : page.url()
    await seedLegacyPosition(page, bookKey, 'An independently saved reading position.')
    const readBook = (key: string) => readLegacyBook(context, key)
    const position = await readBook(bookKey)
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
      await page.locator(selector).evaluate(
        (article, start) => {
          document.querySelector<HTMLElement>('#clip')!.style.width = '240px'
          article.scrollLeft = start
        },
        spread === 'same' ? 480 : 0
      )
      await afterNextFrames(page)
    }
    if (paginated && spread !== 'same') {
      await page.locator(selector).evaluate(article => {
        article.addEventListener(
          'scroll',
          () => {
            article.setAttribute('data-locate-rebuilt', 'true')
            if (article.hasAttribute('data-tomeshelf-locate')) {
              article.setAttribute(
                'data-locate-began-before-scroll',
                String(article.hasAttribute('data-locate-request'))
              )
            }
            const paragraph = article.querySelector('p')!
            paragraph.replaceChildren(
              ...Array.from(paragraph.childNodes, node => node.cloneNode(true))
            )
          },
          { once: true }
        )
      })
    }
    await expect.poll(() => readingPositionPuts(context)).toMatchObject([
      { bookKey, anchor: { sentence, sourceUrl: page.url() } },
    ])
    const puts = await readingPositionPuts(context)
    const translations = await translatePosts(context)
    const lookups = await wordLookupPosts(context)
    const definitions = await dictionaryReads(context)
    const locate = panel.getByRole('button', { name: 'Locate in article' })
    const unavailable = panel.getByRole('status').filter({
      hasText: /^Sentence location unavailable\.$/,
    })
    await locate.click()
    await page.bringToFront()
    expect(await activeSentenceText(page)).toBe(sentence)
    if (paginated && spread !== 'same') {
      await expect(page.locator(selector)).toHaveAttribute(
        'data-locate-rebuilt',
        'true'
      )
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
          const clip = document.querySelector('#clip')?.getBoundingClientRect()
          if (clip && (rect.left < clip.left || rect.right > clip.right))
            return false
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
    if (spread) {
      const article = page.locator(selector)
      await expect(article).toHaveAttribute('data-locate-completion', /.+/)
      const departure = spread === 'same' ? '480' : '0'
      await expect(article).toHaveAttribute('data-locate-departure', departure)
      if (spread === 'cross') {
        await expect(article).toHaveAttribute(
          'data-locate-began-before-scroll',
          'true'
        )
      }
      expect(await article.getAttribute('data-locate-settled')).toBe(
        String(await article.evaluate(el => el.scrollLeft))
      )
      expect(
        JSON.parse((await article.getAttribute('data-locate-completion'))!)
      ).toEqual({
        requestId: await article.getAttribute('data-locate-request'),
        bookId: 'pagination-fixture',
        document: 1,
        render: 42,
        token: 9,
        block: 1,
        offset: 141,
      })
    }
    expect(await translatePosts(context)).toEqual(translations)
    expect(await wordLookupPosts(context)).toEqual(lookups)
    expect(await dictionaryReads(context)).toEqual(definitions)
    expect(await readingPositionPuts(context)).toEqual(puts)
    expect(await readBook(bookKey)).toEqual(position)
    await expect(page).toHaveURL(`${FIXTURE_ORIGIN}${path}`)
    await page.bringToFront()
    await page.keyboard.press('Escape')
    await expect.poll(mark).toBe(false)
    if (paginated && !spread) {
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
      await expect(unavailable).toBeVisible()
      await expect
        .poll(() => article.evaluate(el => [el.scrollLeft, window.scrollY]))
        .toEqual([0, 37])
      await expect(article).toContainText('The eagle flies.')
      await expect.poll(mark).toBe(false)
    }
    await page.reload()
    await enableLearningMode(page, extensionId)
    await locate.click()
    await expect(locate).toBeEnabled()
    await expect(unavailable).toBeVisible()
    await expect.poll(mark).toBe(false)
    // Drain any write Locate could have queued before checking for extra PUTs.
    const flush = await panel.evaluate(async () => {
      const { positionSession } = await chrome.runtime.sendMessage({ type: 'learningAccess' })
      return chrome.runtime.sendMessage({ type: 'flushReadingPositions', positionSession })
    })
    expect(flush).toEqual({ ok: true })
    expect(await readingPositionPuts(context)).toEqual(puts)
    if (!paginated) {
      const captured = puts[0].anchor
      await page.goto('/tomeshelf-paginated.html?restored&sentence-marks')
      const otherBook = `${FIXTURE_ORIGIN}/?enx-tomeshelf-book=pagination-fixture`
      const previous = await readBook(otherBook)
      const pin = panel.getByRole('button', { name: 'Pin', exact: true })
      await expect(pin).toBeEnabled()
      await pin.click()
      await expect(
        panel.getByRole('button', { name: 'Pinned', exact: true })
      ).toBeDisabled()
      const saved = await readBook(bookKey)
      ok(saved?.position, 'pinning updates the source book reading position')
      expect(saved.position.occurredAt).toBeGreaterThan(captured.occurredAt)
      expect(saved.position).toEqual({
        ...captured,
        occurredAt: saved.position.occurredAt,
      })
      expect(saved.pins).toEqual([
        { id: expect.any(String), anchor: saved.position },
      ])
      expect(await readBook(otherBook)).toEqual(previous)
    }
  })
}
