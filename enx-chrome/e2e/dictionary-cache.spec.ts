import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import {
  clickHighlightedWord,
  clickWord,
  dictionaryReads,
  enableLearningMode,
  getHighlightedWords,
  mockBackendFetch,
  waitForContentScript,
  wordLookupPosts,
} from './helpers'

const cacheWord = {
  Id: 'cache-word',
  Chinese: '缓存释义',
  LoadCount: 3,
  Origin: 'ecdict',
}

async function clickAgainOverQuota(page: Page, quotaUpgrade: boolean) {
  const context = page.context()
  await clickHighlightedWord(page, 0)
  await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
  await page.getByTestId('word-popover-close').click()
  await mockBackendFetch(context, {
    wordData: cacheWord,
    lookupPostStatus: 429,
    quotaUpgrade,
  })
  await clickHighlightedWord(page, 0)
}

test.describe('Local dictionary cache (ADR-061, ADR-079)', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  test.beforeEach(
    async ({ context, page, extensionId, signedIn: _signedIn }) => {
      await mockBackendFetch(context, {
        wordData: cacheWord,
        explanationLanguage: 'zh-Hans',
        lookupPostDelayMs: 1500,
      })
      await page.goto('/test-page.html', { waitUntil: 'domcontentloaded' })
      await enableLearningMode(page, extensionId)
      await page.bringToFront()
      await waitForContentScript(page)
    }
  )

  test('a repeat click skips the QUERY and sends one POST, displaying the definition before the count', async ({
    page,
    context,
  }) => {
    await clickHighlightedWord(page, 0)
    await expect(page.getByTitle('Looked up 4 times')).toBeVisible()
    await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
    await page.getByTestId('word-popover-close').click()
    await clickHighlightedWord(page, 0)
    await expect(page.getByText('缓存释义', { exact: true })).toBeVisible()
    await expect(page.getByTitle('Looked up 4 times')).toHaveCount(0)
    await expect
      .poll(() => wordLookupPosts(context))
      .toEqual([{ wordId: 'cache-word' }, { wordId: 'cache-word' }])
    expect(await dictionaryReads(context)).toHaveLength(1)
    await expect(page.getByTitle('Looked up 4 times')).toBeVisible()
  })

  test('a reload reuses the persisted definition', async ({
    page,
    context,
    extensionId,
  }) => {
    await clickHighlightedWord(page, 0)
    await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await enableLearningMode(page, extensionId)
    await page.bringToFront()
    await waitForContentScript(page)
    await clickHighlightedWord(page, 0)
    await expect(page.getByText('缓存释义', { exact: true })).toBeVisible()
    await expect.poll(() => wordLookupPosts(context)).toHaveLength(2)
    expect(await dictionaryReads(context)).toHaveLength(1)
    expect((await wordLookupPosts(context))[1]).toEqual({
      wordId: 'cache-word',
    })
  })

  test('quota refusal leaves the cached definition above the upgrade notice', async ({
    page,
  }) => {
    await clickAgainOverQuota(page, true)
    const definition = page.getByText('缓存释义', { exact: true })
    const notice = page.getByTestId('word-popover-lookup-notice')
    await expect(definition).toBeVisible()
    await expect(notice).toContainText("You've used up today's free lookups")
    await expect(notice.getByRole('link', { name: 'Upgrade' })).toBeVisible()
    const defBox = await definition.boundingBox()
    const noticeBox = await notice.boundingBox()
    expect(noticeBox!.y).toBeGreaterThanOrEqual(defBox!.y + defBox!.height)
    await page.screenshot({ path: 'test-results/dictionary-cache-quota.png' })
  })

  test("a quota refusal with no upgrade flag shows the server's message and no link", async ({
    page,
  }) => {
    await clickAgainOverQuota(page, false)
    const notice = page.getByTestId('word-popover-lookup-notice')
    await expect(notice).toHaveText(
      'Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit.'
    )
    await expect(notice.getByRole('link')).toHaveCount(0)
  })

  test('highlighted words arrive in one batch QUERY, so a click sends only the POST', async ({
    page,
    context,
  }) => {
    await expect.poll(() => dictionaryReads(context)).toHaveLength(1)
    const [batch] = (await dictionaryReads(context)) as Read[]
    expect(batch.method).toBe('QUERY')
    expect(batch.body.words).toEqual(
      expect.arrayContaining(['software', 'development', 'complex'])
    )
    expect(new Set(batch.body.words).size).toBe(batch.body.words.length)
    expect(batch.body.words).not.toContain('careful')

    await clickHighlightedWord(page, 0)
    await expect(page.getByText('缓存释义', { exact: true })).toBeVisible()
    await expect.poll(() => wordLookupPosts(context)).toHaveLength(1)
    expect(await dictionaryReads(context)).toHaveLength(1)
  })

  test('a first click on a word not highlighted reads it with one JSON QUERY', async ({
    page,
    context,
  }) => {
    await expect.poll(() => dictionaryReads(context)).toHaveLength(1)
    await clickWord(page, 'careful')
    await expect(page.getByText('缓存释义', { exact: true })).toBeVisible()
    const reads = (await dictionaryReads(context)) as Read[]
    expect(reads).toHaveLength(2)
    expect(reads[1].method).toBe('QUERY')
    expect(reads[1].body.words).toEqual(['careful'])
  })
})

type Read = { method: string; body: { words: string[] } }

const prefixEntry = {
  Id: 'prefix-pre',
  Chinese: '在……之前',
  Origin: 'ecdict',
  Senses: [{ pos: 'prefix', gloss: 'Before in time' }],
}
const standaloneEntry = {
  Id: 'standalone-pre',
  Chinese: '炼油工程师',
  Origin: 'ecdict',
  Senses: [{ pos: 'abbreviation', gloss: 'Petroleum Refining Engineer' }],
}

async function openPrefixArticle(page: Page, extensionId: string) {
  await page.goto('/unicode-hyphens.html')
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page, { emptyReviewList: true })
}

for (const explanationLanguage of ['zh-Hans', 'en'] as const) {
  test(`clicking an en-dash prefix uses its own definition and review state in ${explanationLanguage}`, async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    test.skip(!loginAvailable, LOGIN_SKIP_REASON)
    await mockBackendFetch(context, {
      reviewWords: [],
      explanationLanguage,
      dictionaryEntries: { 'pre-': prefixEntry, pre: standaloneEntry },
    })
    await openPrefixArticle(page, extensionId)

    const popover = await clickWord(page, 'pre', '#en-dash')
    const gloss =
      explanationLanguage === 'en'
        ? prefixEntry.Senses[0].gloss
        : prefixEntry.Chinese
    await expect
      .poll(() => dictionaryReads(context))
      .toMatchObject([{ body: { words: ['pre-'] } }])
    await expect(popover.getByText(gloss, { exact: true })).toBeVisible()
    await expect
      .poll(() => wordLookupPosts(context))
      .toEqual([{ wordId: prefixEntry.Id }])
    await expect
      .poll(async () => (await getHighlightedWords(page)).map(w => w.text))
      .toEqual(['pre'])
    // The only range belongs to the prefix paragraph, even though both
    // paragraphs contain the same visible spelling.
    const [underlined] = await getHighlightedWords(page)
    const standalone = await page.locator('#standalone').boundingBox()
    expect(underlined.y).toBeLessThan(standalone!.y)

    await popover.getByTestId('word-popover-close').click()
    await clickWord(page, 'company', '#en-dash')
    await expect
      .poll(() => dictionaryReads(context))
      .toMatchObject([
        { body: { words: ['pre-'] } },
        { body: { words: ['company'] } },
      ])
  })
}

test('a standalone answer for a prefix is displayed but the next click reads and records the corrected entry', async ({
  context,
  page,
  extensionId,
  signedIn: _signedIn,
}) => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  await mockBackendFetch(context, {
    reviewWords: [],
    explanationLanguage: 'zh-Hans',
    dictionaryEntries: { 'pre-': { ...standaloneEntry, Word: 'pre' } },
  })
  await openPrefixArticle(page, extensionId)
  const popover = await clickWord(page, 'pre', '#en-dash')
  await expect(
    popover.getByText(standaloneEntry.Chinese, { exact: true })
  ).toBeVisible()
  expect(await wordLookupPosts(context)).toEqual([])
  expect(await getHighlightedWords(page)).toEqual([])
  await popover.getByTestId('word-popover-close').click()

  await mockBackendFetch(context, {
    reviewWords: [],
    explanationLanguage: 'zh-Hans',
    dictionaryEntries: { 'pre-': prefixEntry },
  })
  await clickWord(page, 'pre', '#en-dash')
  await expect(
    popover.getByText(prefixEntry.Chinese, { exact: true })
  ).toBeVisible()
  expect(await dictionaryReads(context)).toMatchObject([
    { body: { words: ['pre-'] } },
    { body: { words: ['pre-'] } },
  ])
  await expect
    .poll(() => wordLookupPosts(context))
    .toEqual([{ wordId: prefixEntry.Id }])
})

test('upgrading the dictionary cache discards legacy prefix definitions in both languages', async ({
  context,
  page,
  extensionId,
  signedIn: _signedIn,
}) => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)
  const worker = await mockBackendFetch(context, {
    reviewWords: [],
    explanationLanguage: 'zh-Hans',
    dictionaryEntries: { 'pre-': prefixEntry },
  })
  await worker.evaluate(
    legacyEntry =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('enx-dictionary-cache', 3)
        open.onupgradeneeded = () => {
          const store = open.result.createObjectStore('entries', {
            keyPath: 'key',
          })
          store.createIndex('lastUsedAt', 'lastUsedAt')
          store.createIndex('language', 'language')
          store.createIndex('languageLastUsed', ['language', 'lastUsedAt'])
        }
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction('entries', 'readwrite')
          for (const language of ['zh-Hans', 'en']) {
            for (const word of ['pre-', 'pre']) {
              const timestamp = Date.now()
              tx.objectStore('entries').put({
                key: `${language}:${word}`,
                language,
                word,
                entry: { ...legacyEntry, English: 'pre' },
                lastUsedAt: timestamp,
                cachedAt: timestamp,
              })
            }
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
        }
      }),
    standaloneEntry
  )
  await openPrefixArticle(page, extensionId)
  const popover = await clickWord(page, 'pre', '#en-dash')
  await expect(
    popover.getByText(prefixEntry.Chinese, { exact: true })
  ).toBeVisible()
  await expect
    .poll(() => wordLookupPosts(context))
    .toEqual([{ wordId: prefixEntry.Id }])
  expect(await dictionaryReads(context)).toMatchObject([
    { body: { words: ['pre-'] } },
  ])
  const keys = await worker.evaluate(
    () =>
      new Promise<IDBValidKey[]>((resolve, reject) => {
        const open = indexedDB.open('enx-dictionary-cache')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const read = db
            .transaction('entries')
            .objectStore('entries')
            .getAllKeys()
          db.close()
          read.onsuccess = () => resolve(read.result)
          read.onerror = () => reject(read.error)
        }
      })
  )
  // The click repopulates only the Chinese prefix entry.
  expect(keys).toEqual(['en:pre', 'zh-Hans:pre', 'zh-Hans:pre-'])
})

for (const paragraph of ['hyphen', 'nonbreaking-hyphen']) {
  test(`a cold click on a Unicode ${paragraph} shares its definition with the ASCII spelling`, async ({
    context,
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    test.skip(!loginAvailable, LOGIN_SKIP_REASON)
    await mockBackendFetch(context, {
      reviewWords: [['software', 1]],
      wordData: { Id: 'compound', Chinese: '众所周知', Origin: 'ecdict' },
      explanationLanguage: 'zh-Hans',
    })
    await page.goto('/unicode-hyphens.html')
    await enableLearningMode(page, extensionId)
    await waitForContentScript(page)
    await expect.poll(() => dictionaryReads(context)).toHaveLength(1)
    const [prefetch] = (await dictionaryReads(context)) as Read[]
    expect(prefetch.body.words).toEqual(['software'])
    expect((await getHighlightedWords(page)).map(({ text }) => text)).toEqual([
      'Software',
      'Software',
    ])

    for (const part of ['well', 'known', 'well-known']) {
      const popover = await clickWord(page, part, `#${paragraph}`)
      await expect(popover.getByText('众所周知', { exact: true })).toBeVisible()
      const reads = (await dictionaryReads(context)) as Read[]
      expect(reads).toHaveLength(2)
      expect(reads[1]).toMatchObject({
        method: 'QUERY',
        body: { words: ['well-known'] },
      })
      await expect(
        popover.getByRole('heading', { name: 'well-known' })
      ).toBeVisible()
      await popover.getByTestId('word-popover-close').click()
    }
  })
}
