import type { BrowserContext, Page } from '@playwright/test'
import { FIXTURE_ORIGIN, loginAvailable, LOGIN_SKIP_REASON, UI_ORIGIN } from './auth'
import { signInMarked, signOutSettled } from './clerk-signin'
import { test as isolatedTest } from './new-user'
import { scaled } from './timeout-scale'
import { expect, test } from './fixtures'
import {
  activeSentenceText,
  afterNextFrames,
  awaitValidSession,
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

const pinId = '5a15ac7e-8b30-4f3e-a227-e393b6091653'

async function pinHttp(context: BrowserContext, limitFirst = false) {
  const [worker] = context.serviceWorkers()
  await worker.evaluate(({ id, limitFirst }) => {
    const posts: unknown[] = []
    Object.assign(self, { __pinPosts: posts })
    const fetch = self.fetch.bind(self)
    self.fetch = async (input, init) => {
      if (!String(input).endsWith('/api/pinned-sentences')) return fetch(input, init)
      if (init?.method !== 'POST' || !new Headers(init.headers).has('Authorization')) {
        return new Response(null, { status: 405 })
      }
      const body = JSON.parse(String(init.body))
      posts.push(body)
      return limitFirst && posts.length === 1
        ? Response.json({ code: 'pin-limit' }, { status: 409 })
        : Response.json({ ...body, id })
    }
  }, { id: pinId, limitFirst })
  return () => worker.evaluate(() => Reflect.get(self, '__pinPosts') as unknown[])
}

async function captureSentence(page: Page, panel: Page, word: string, selector: string) {
  await page.bringToFront()
  const popover = await clickWord(page, word, selector)
  await popover.getByTestId('word-popover-sentence-translation').click()
  const sentence = await activeSentenceText(page)
  await expect(panel.getByTestId('sidepanel-sentence')).toBeVisible()
  await expect(panel.getByTestId('sidepanel-chinese')).toBeVisible()
  await page.keyboard.press('Escape')
  return sentence
}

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
    const sentence = await captureSentence(page, panel, word, selector)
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
      const before = await Promise.all([readBook(bookKey), readBook(otherBook)])
      const posts = await pinHttp(context, true)
      const pin = panel.getByRole('button', { name: 'Pin', exact: true })
      await pin.click()
      await expect(panel.getByText('Pin limit reached for this book. Unpin a sentence and try again.')).toBeVisible()
      await pin.click()
      await expect(panel.getByRole('button', { name: 'Pinned', exact: true })).toBeDisabled()
      const requests = await posts()
      expect(requests).toHaveLength(2)
      expect(requests[0]).toMatchObject({
        requestId: expect.any(String),
        bookKey,
        anchor: { sentence: captured.sentence, sourceUrl: captured.sourceUrl },
      })
      expect(requests[1]).toEqual(requests[0])
      expect(await Promise.all([readBook(bookKey), readBook(otherBook)])).toEqual(before)
      expect(await readingPositionPuts(context)).toEqual(puts)
    }
  })
}

isolatedTest('a closed panel drops confirmed pins after same-account re-login', { tag: '@isolated' }, async ({
  page, context, extensionId, newUser,
}) => {
  isolatedTest.skip(!loginAvailable, LOGIN_SKIP_REASON)
  isolatedTest.setTimeout(scaled(120_000))
  const { path, selector, word } = cases[0]
  await mockBackendFetch(context, { reviewWords: [[word, 1]] })
  const posts = await pinHttp(context)
  await page.goto(path)
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page)
  const panel = await openSidePanel(context, extensionId, path)
  await captureSentence(page, panel, word, selector)
  await panel.getByRole('button', { name: 'Pin', exact: true }).click()
  await expect(panel.getByRole('button', { name: 'Pinned' })).toBeDisabled()
  await panel.close()

  const website = await context.newPage()
  await website.goto(UI_ORIGIN)
  await signOutSettled(website)
  await signInMarked('isolated', { page: website, emailAddress: newUser.email })
  const reopened = await openSidePanel(context, extensionId, path)
  expect((await awaitValidSession(reopened)).id).toBe(newUser.localUserId)
  await expect(reopened.getByRole('button', { name: 'Pin', exact: true })).toBeEnabled()
  expect(await posts()).toHaveLength(1)
  await reopened.getByRole('button', { name: 'Pin', exact: true }).click()
  await expect(reopened.getByRole('button', { name: 'Pinned' })).toBeDisabled()
  const requests = await posts()
  expect(requests).toHaveLength(2)
  expect(requests[1]).not.toEqual(requests[0])
})
