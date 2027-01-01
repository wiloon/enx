import { BrowserContext, expect, Locator, Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { FIXTURE_ORIGIN } from './auth'
import { scaled } from './timeout-scale'
import { ACCOUNT_SESSION_OWNER_KEY } from '../src/lib/accountSession'
import {
  normalizeWhitespace,
  storageKeyFor,
  type BookRecord,
  type ReadingAnchor,
  type UserBooks,
} from '../src/lib/readingPositions'
import { buildReadingAnchor } from '../src/lib/readingAnchor'

/**
 * Helper utilities for E2E tests
 */

// NOTE (ADR-011 issue #11 / #14): highlighting is painted with the CSS Custom
// Highlight API. There are no marker elements -- the DOM has no `.enx-word`
// nodes. A highlighted word is a Range registered in `CSS.highlights` under an
// `enx-hl-*` name; a lookup is a coordinate click on the word's on-screen box.
// Keep this in sync with WordProcessor.HIGHLIGHT_NAME_PREFIX (src/lib/wordProcessor.ts);
// the e2e specs are outside the src tsconfig so it can't be imported here.
export const HIGHLIGHT_NAME_PREFIX = 'enx-hl-'

/**
 * Navigate to extension popup
 */
export async function openPopup(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.waitForLoadState('domcontentloaded')
}

/**
 * Polls `validateSession` (GET /api/me through the background) from an
 * extension page until the extension has synced a Clerk session and enx-api
 * accepted its JWT. Returns the user enx-api reports. With `expectedEmail`,
 * a session for another user keeps the poll going.
 */
export async function awaitValidSession(
  popup: Page,
  expectedEmail?: string
): Promise<{ id: string; email: string }> {
  let user = { id: '', email: '' }
  await expect(async () => {
    const result = await popup.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'validateSession' })
    )
    expect(result?.success, JSON.stringify(result)).toBe(true)
    expect(result?.data?.id).toEqual(expect.any(String))
    if (expectedEmail !== undefined) {
      expect(result.data.email).toBe(expectedEmail)
    }
    user = result.data
  }).toPass({ timeout: scaled(30_000) })
  return user
}

/**
 * Navigate to extension options page
 */
export async function openOptions(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/options.html`)
  await page.waitForLoadState('domcontentloaded')
}

/**
 * Flip the "Highlight vocabulary while reading" preference on the options
 * page, the way a user does (ADR-011 Decision 3).
 */
export async function setHighlightPref(
  page: Page,
  extensionId: string,
  enabled: boolean
) {
  const optionsPage = await page.context().newPage()
  await openOptions(optionsPage, extensionId)
  const toggle = optionsPage.locator('[data-testid="word-highlight-toggle"]')
  await expect(toggle).toBeVisible()
  if (enabled) await toggle.check()
  else await toggle.uncheck()
  // The write is async: closing the page before it lands would drop it.
  // Keep in sync with WORD_HIGHLIGHT_KEY (src/config/preferences.ts). Callers
  // wait for the content script's repaint themselves.
  await expect
    .poll(() =>
      optionsPage.evaluate(async key => {
        const stored = await chrome.storage.local.get(key)
        return stored[key] ?? true
      }, 'enx-word-highlight-enabled')
    )
    .toBe(enabled)
  await optionsPage.close()
}

/**
 * Turn on the hover sentence-translate button, which is off by default
 * (src/config/preferences.ts). Call before the article loads, so the content
 * script reads it on start.
 */
export async function enableHoverSentenceTranslate(
  context: BrowserContext,
  extensionId: string
) {
  const worker =
    context
      .serviceWorkers()
      .find(sw => sw.url().startsWith(`chrome-extension://${extensionId}/`)) ??
    (await context.waitForEvent('serviceworker', {
      predicate: sw =>
        sw.url().startsWith(`chrome-extension://${extensionId}/`),
    }))
  // Keep in sync with HOVER_SENTENCE_TRANSLATE_KEY.
  await worker.evaluate(async key => {
    await chrome.storage.local.set({ [key]: true })
  }, 'enx-hover-sentence-translate-enabled')
}

export async function openMixedReading(page: Page, extensionId: string) {
  await mockBackendFetch(page.context(), { reviewWords: [['kubernetes', 1]] })
  await setHighlightPref(page, extensionId, true)
  await enableHoverSentenceTranslate(page.context(), extensionId)
  await page.goto('/mixed-reading.html')
  await enableLearningMode(page, extensionId)
  await waitForContentScript(page)
  await page.bringToFront()
}

/**
 * Wait until highlighting has actually been painted: the content script's
 * `<style data-enx-highlight-styles>` is in the head AND `CSS.highlights` holds
 * at least one non-empty `enx-hl-*` entry. The style tag alone only proves the
 * script evaluated (it is injected at load, before learning mode); the registry
 * check is what tells us `processArticleContent` finished a paint.
 *
 * `emptyReviewList`: the user's review list is empty, so there is nothing to
 * paint. enableLearningMode already waited for enxRun's success reply, which
 * comes once processing finished, so only the style tag is checked.
 */
export async function waitForContentScript(
  page: Page,
  { timeout = 10000, emptyReviewList = false } = {}
) {
  await page.waitForFunction(
    ({ prefix, emptyReviewList }) => {
      if (!document.head.querySelector('style[data-enx-highlight-styles]')) {
        return false
      }
      if (emptyReviewList) return true
      const registry = (
        CSS as unknown as { highlights?: Iterable<[string, { size: number }]> }
      ).highlights
      if (!registry) return false
      for (const [name, highlight] of registry) {
        if (name.startsWith(prefix) && highlight.size > 0) return true
      }
      return false
    },
    { prefix: HIGHLIGHT_NAME_PREFIX, emptyReviewList },
    { timeout }
  )
}

// Sends a page action to the article tab's content script, as the popup does,
// retrying while the just-loaded page's content script is not listening yet.
export async function sendArticleAction(
  context: BrowserContext,
  page: Page,
  action: string
) {
  return context.serviceWorkers()[0].evaluate(
    async ({ url, action }) => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url === url)
      if (!tab?.id) throw new Error('Article tab not found')
      const deadline = Date.now() + 5000
      for (;;) {
        try {
          return await chrome.tabs.sendMessage(
            tab.id,
            { action },
            { frameId: 0 }
          )
        } catch (error) {
          if (
            !String(error).includes('Receiving end does not exist') ||
            Date.now() >= deadline
          )
            throw error
          await new Promise(resolve => setTimeout(resolve, 50))
        }
      }
    },
    { url: page.url(), action }
  )
}

/**
 * Enable learning mode on current page
 * Works around Playwright's limitations with chrome.tabs.query active tab
 */
export async function enableLearningMode(page: Page, extensionId: string) {
  // Get the target page URL
  const targetUrl = page.url()

  // Run the enable logic in the extension's service worker, which has the
  // chrome.tabs API. Not the popup page: with no Clerk session (a fresh
  // profile, ADR-095) Clerk navigates the popup while it loads, which destroys
  // the evaluate's execution context.
  const context = page.context()
  let worker = context
    .serviceWorkers()
    .find(sw => sw.url().startsWith(`chrome-extension://${extensionId}/`))
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', {
      predicate: sw =>
        sw.url().startsWith(`chrome-extension://${extensionId}/`),
    })
  }

  const result = await worker.evaluate(async url => {
    try {
      // Find the tab with our target URL
      const tabs = await chrome.tabs.query({})
      const targetTab = tabs.find(tab => tab.url === url)

      if (!targetTab?.id) {
        return { success: false, error: `Tab not found for URL: ${url}` }
      }

      // Send enxRun message to that specific tab's content script. The
      // manifest injects a loader at document_end that import()s the real
      // module, so right after goto(domcontentloaded) the listener may not
      // exist yet: retry only that error, briefly.
      const deadline = Date.now() + 5000
      for (;;) {
        try {
          return await chrome.tabs.sendMessage(targetTab.id, {
            action: 'enxRun',
          })
        } catch (error) {
          const notReady = /Receiving end does not exist/.test(
            (error as Error).message
          )
          if (!notReady || Date.now() > deadline) throw error
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
    } catch (error) {
      return { success: false, error: (error as Error).message }
    }
  }, targetUrl)

  console.log('Enable learning mode result:', result)

  if (!result || !result.success) {
    throw new Error(
      `Failed to enable learning mode: ${result?.error || 'Unknown error'}`
    )
  }

  // enxRun answers once processing finished; the paint window then paints
  // from IntersectionObserver callbacks, which follow the next frames.
  await afterNextFrames(page)
}

/**
 * Resolve after two rendered frames and one more task: by then the page's
 * IntersectionObserver callbacks, rAF work and `setTimeout(0)` deferrals
 * (e.g. the overlay's click-outside listener) queued before this call have
 * run. A wait on the page's own event loop, not on the clock, so it holds on a
 * loaded host.
 */
export async function afterNextFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve, 0))
        )
      )
  )
}

/**
 * The text of the sentence the content script marks after "translate this
 * sentence" (ADR-025; WordProcessor.ACTIVE_SENTENCE_HIGHLIGHT_NAME), waiting
 * until it is set. A word click clears the previous mark, so call this after
 * the send that should set it. Lets a test tell a new sentence from one it
 * already sent, and wait for that sentence's result instead of the clock.
 */
export async function activeSentenceText(page: Page): Promise<string> {
  let text = ''
  await expect
    .poll(async () => {
      text = await page.evaluate(() => {
        const registry = (
          CSS as unknown as { highlights: Map<string, Iterable<Range>> }
        ).highlights
        const highlight = registry.get('enx-active-sentence')
        if (!highlight) return ''
        for (const range of highlight) return range.toString()
        return ''
      })
      return text
    })
    .not.toBe('')
  return text.replace(/\s+/g, ' ').trim()
}

export interface HighlightedWord {
  /** The word's text (Range.toString()). */
  text: string
  /** Viewport-relative centre of the word's client rect, a click point. */
  x: number
  y: number
  width: number
  height: number
}

/**
 * Every highlighted word currently painted by the CSS Custom Highlight API, in
 * document order, each with the viewport-relative centre of its client rect.
 * Runs in the page so it can read `CSS.highlights`.
 *
 * `scrollIndexIntoView` (an index into the returned array) scrolls that one
 * word into view first *only if it is off-screen* -- so callers that click a
 * word below the fold get valid coordinates, while callers reasoning about a
 * word's on-screen position (viewport-edge anchoring) keep it where it was.
 * Every rect in the result is measured after that scroll, so they stay mutually
 * consistent.
 */
export async function getHighlightedWords(
  page: Page,
  opts: { scrollIndexIntoView?: number } = {}
): Promise<HighlightedWord[]> {
  return await page.evaluate(
    ({ prefix, scrollIndex }) => {
      const registry = (
        CSS as unknown as { highlights?: Iterable<[string, Iterable<Range>]> }
      ).highlights
      if (!registry) return []

      const ranges: Range[] = []
      for (const [name, highlight] of registry) {
        if (!name.startsWith(prefix)) continue
        for (const range of highlight) ranges.push(range)
      }
      ranges.sort((a, b) => {
        const cmp = a.compareBoundaryPoints(Range.START_TO_START, b)
        return cmp !== 0 ? cmp : a.compareBoundaryPoints(Range.END_TO_END, b)
      })

      const target = scrollIndex == null ? undefined : ranges[scrollIndex]
      if (target) {
        const r = target.getBoundingClientRect()
        const offScreen =
          r.top < 0 ||
          r.left < 0 ||
          r.bottom > window.innerHeight ||
          r.right > window.innerWidth
        if (offScreen) {
          const host =
            target.startContainer.nodeType === Node.ELEMENT_NODE
              ? (target.startContainer as Element)
              : target.startContainer.parentElement
          host?.scrollIntoView({ block: 'center', inline: 'nearest' })
        }
      }

      return ranges.map(range => {
        const rect = range.getBoundingClientRect()
        return {
          text: range.toString(),
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
        }
      })
    },
    { prefix: HIGHLIGHT_NAME_PREFIX, scrollIndex: opts.scrollIndexIntoView }
  )
}

/**
 * Count of highlighted words on the page: total number of ranges registered
 * across every `enx-hl-*` entry in `CSS.highlights`.
 */
export async function getHighlightedWordsCount(page: Page): Promise<number> {
  return await page.evaluate(prefix => {
    const registry = (
      CSS as unknown as { highlights?: Iterable<[string, { size: number }]> }
    ).highlights
    if (!registry) return 0
    let total = 0
    for (const [name, highlight] of registry) {
      if (name.startsWith(prefix)) total += highlight.size
    }
    return total
  }, HIGHLIGHT_NAME_PREFIX)
}

/**
 * The `enx-hl-*` highlight names currently registered in `CSS.highlights`
 * (one per review bucket that has at least one word).
 */
export async function getHighlightNames(page: Page): Promise<string[]> {
  return await page.evaluate(prefix => {
    const registry = (
      CSS as unknown as { highlights?: Iterable<[string, unknown]> }
    ).highlights
    if (!registry) return []
    const names: string[] = []
    for (const [name] of registry) {
      if (name.startsWith(prefix)) names.push(name)
    }
    return names
  }, HIGHLIGHT_NAME_PREFIX)
}

/**
 * Whether a given word (by its text, case-insensitive) is currently painted as
 * a highlight. After "Mark Known" the word's Range drops out of every bucket,
 * so this returns false.
 */
export async function isWordHighlighted(
  page: Page,
  text: string
): Promise<boolean> {
  const words = await getHighlightedWords(page)
  return words.some(w => w.text.toLowerCase() === text.toLowerCase())
}

/**
 * Click the nth highlighted word (document order) by dispatching a real mouse
 * click at the centre of its on-screen box. Scrolls the word into view first
 * if it is off-screen. Returns the word's text.
 */
export async function clickHighlightedWord(
  page: Page,
  wordIndex = 0
): Promise<string> {
  const words = await getHighlightedWords(page, {
    scrollIndexIntoView: wordIndex,
  })
  const word = words[wordIndex]
  if (!word) {
    throw new Error(
      `No highlighted word at index ${wordIndex} (have ${words.length})`
    )
  }
  await page.mouse.click(word.x, word.y)
  return word.text
}

/**
 * Clicks the first occurrence of `word` in the first paragraph matching
 * `paragraphSelector` and waits for its popover. A DOM Range locates the
 * word's screen box, so the word need not be highlighted (a user with no
 * vocabulary has no paint).
 */
export async function clickWord(
  page: Page,
  word: string,
  paragraphSelector = 'article p'
): Promise<Locator> {
  await page.bringToFront()
  const paragraph = page.locator(paragraphSelector).first()
  await paragraph.scrollIntoViewIfNeeded()
  const point = await paragraph.evaluate((element, w) => {
    const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const offset = node.textContent?.indexOf(w) ?? -1
      if (offset < 0) continue
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + w.length)
      const box = range.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    throw new Error(`The article must contain the word ${w}`)
  }, word)
  await page.mouse.click(point.x, point.y)
  const popover = page.locator('#enx-anchored-overlay')
  await expect(popover.getByTestId('word-popover-content')).toBeVisible()
  return popover
}

/**
 * Click a highlighted word and wait for the translation popup.
 */
export async function clickWordAndWaitForPopup(page: Page, wordIndex = 0) {
  // Close any existing popup first by pressing Escape
  await page.keyboard.press('Escape')
  await expect(page.locator('#enx-anchored-overlay')).toHaveCount(0)

  await clickHighlightedWord(page, wordIndex)

  // Wait for translation popup (correct ID is enx-anchored-overlay). Not
  // waitForSelector: its unused ElementHandle would pin the overlay in memory.
  await page.locator('#enx-anchored-overlay').waitFor()
}

type MockWordData = Partial<{
  // Set it to have the lookup counted: the client then sends
  // POST /api/me/word-lookups, recorded for wordLookupPosts().
  Id: string
  Key: string
  English: string
  Pronunciation: string
  Chinese: string
  LoadCount: number
  Known: boolean
  WordType: number
  Origin: string
  ExplanationLanguage: 'zh-Hans' | 'en'
  Senses: { pos: string; gloss: string; example?: string }[]
  LemmaNote: string
  PronunciationUS: string
  PronunciationUK: string
}>

/**
 * Stub the extension's backend API calls so tests don't depend on a real
 * enx-api backend or a valid Clerk session.
 *
 * background.ts's message handlers call `fetch()` directly inside the
 * service worker. MV3 content scripts run in an isolated world, so a
 * page-level `page.addInitScript` patch to `chrome.runtime.sendMessage`
 * never reaches it (separate JS realm); `context.route()` doesn't intercept
 * service-worker fetches either. Patching `self.fetch` inside the service
 * worker itself via `Worker.evaluate()` is what actually works.
 */
export async function mockBackendFetch(
  context: BrowserContext,
  options: {
    wordData?: MockWordData
    dictionaryEntries?: Record<string, MockWordData & { Word?: string }>
    /**
     * The GET /api/me/review-words answer, as [english, queryCount] pairs
     * (ADR-069). Defaults to FIXTURE_REVIEW_WORDS, each looked up
     * wordData.LoadCount times.
     */
    reviewWords?: [string, number][]
    holdSentenceTranslation?: boolean
    translateFails?: boolean
    translateUnauthorized?: boolean
    /**
     * Delay before answering QUERY /api/dictionary/entries. Used to keep the loading
     * state on screen long enough to scroll the word off (#523).
     */
    lookupDelayMs?: number
    lookupPostDelayMs?: number
    lookupPostStatus?: number
    /**
     * Lookup quota left today, spent as enx-api does (ADR-079 Decision 5):
     * a QUERY costs its word count and is refused whole with 429 when it
     * exceeds what is left; a lookup POST costs one. Unlimited by default.
     * A small value refuses the prefetch batch but lets a click through.
     */
    dailyQuotaLeft?: number
    /**
     * false: the quota 429 omits `upgrade`, as enx-api's does for anyone but a
     * confirmed free user (ADR-029 Decision 5). Defaults to true.
     */
    quotaUpgrade?: boolean
    /**
     * Set it to stub GET and PUT /api/me/preferences with this explanation
     * language (ADR-129). Unset leaves preferences requests unstubbed.
     */
    explanationLanguage?: 'zh-Hans' | 'en'
    aiWordFallback?: boolean
    /**
     * Fields both sentence endpoints answer with, over the default
     * `chinese` (e.g. `pairs`, ADR-103).
     */
    sentenceReply?: Record<string, unknown>
    /**
     * Recording object returned for POST /api/pronunciation/recording and
     * POST /api/anonymous/pronunciation/recording. Defaults to missing.
     */
    pronunciationRecording?: Record<string, unknown> | null
  } = {}
) {
  let [sw] = context.serviceWorkers()
  if (!sw) sw = await context.waitForEvent('serviceworker')

  const wordData = {
    Key: 'stub',
    English: 'stub',
    Pronunciation: '[stʌb]',
    Chinese: '存根',
    LoadCount: 1,
    Known: false,
    WordType: 0,
    ...options.wordData,
  }
  const reviewWords =
    options.reviewWords ??
    FIXTURE_REVIEW_WORDS.map((word): [string, number] => [
      word,
      wordData.LoadCount,
    ])
  const holdSentenceTranslation = options.holdSentenceTranslation ?? false
  const translateFails = options.translateFails ?? false
  const translateUnauthorized = options.translateUnauthorized ?? false
  const lookupDelayMs = options.lookupDelayMs ?? 0
  const lookupPostDelayMs = options.lookupPostDelayMs ?? 0
  const lookupPostStatus = options.lookupPostStatus ?? 200
  const dailyQuotaLeft = options.dailyQuotaLeft ?? null
  const quotaUpgrade = options.quotaUpgrade ?? true
  const explanationLanguage = options.explanationLanguage ?? null
  const sentenceReply = options.sentenceReply ?? {}
  const pronunciationRecording = options.pronunciationRecording ?? null

  await sw.evaluate(
    ({
      wordData,
      dictionaryEntries,
      reviewWords,
      holdSentenceTranslation,
      translateFails,
      translateUnauthorized,
      lookupDelayMs,
      lookupPostDelayMs,
      lookupPostStatus,
      dailyQuotaLeft,
      quotaUpgrade,
      explanationLanguage,
      aiWordFallback,
      sentenceReply,
      pronunciationRecording,
    }) => {
      let language = explanationLanguage
      let languageSwitch: boolean | null = null
      let automaticAi = aiWordFallback
      let quotaLeft = dailyQuotaLeft ?? Number.MAX_SAFE_INTEGER
      const positionPuts: ReadingPositionPut[] = []
      const positionReads: string[] = []
      const positions = new Map<string, ReadingAnchor>()
      ;(self as unknown as Record<string, unknown>).__enxPositionPuts = positionPuts
      ;(self as unknown as Record<string, unknown>).__enxPositionReads = positionReads
      ;(self as unknown as Record<string, unknown>).__enxTranslatePosts = []
      ;(self as unknown as Record<string, unknown>).__enxPronunciationPosts = []
      // The quota refusal enx-api sends a free user.
      const quotaResponse = (status: number) =>
        new Response(
          JSON.stringify({
            code: 'lookup_quota_exceeded',
            message:
              'Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit.',
            ...(quotaUpgrade ? { upgrade: true } : {}),
          }),
          { status, headers: { 'Content-Type': 'application/json' } }
        )
      // Spends `cost`, or answers that refusal when it can't.
      const quotaRefusal = (cost: number) => {
        if (cost <= quotaLeft) {
          quotaLeft -= cost
          return null
        }
        return quotaResponse(429)
      }
      const realFetch = self.fetch.bind(self)
      self.fetch = async (input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : ((input as Request).url ?? String(input))

        if (/\/api\/reading-positions(?:[/?]|$)/.test(url)) {
          if (init?.method === 'GET') {
            const bookKey = new URL(url).searchParams.get('bookKey')
            if (bookKey === null) {
              return Response.json({ positions: Array.from(positions, ([bookKey, anchor]) => ({ bookKey, anchor })) })
            }
            positionReads.push(bookKey)
            return Response.json({ position: positions.get(bookKey) ?? null })
          }
          if (init?.method !== 'PUT' || !init.body)
            return new Response(null, { status: 405 })
          const { bookKey, anchor } = JSON.parse(String(init.body))
          positionPuts.push({ bookKey, anchor, receivedAt: Date.now() })
          const previous = positions.get(bookKey)
          const position = previous && previous.occurredAt > anchor.occurredAt ? previous : anchor
          positions.set(bookKey, position)
          return Response.json({ position })
        }

        if ((language || automaticAi !== undefined) && url.includes('/api/me/preferences')) {
          if (init?.method === 'PUT') {
            const changes = JSON.parse(String(init.body))
            if (typeof changes.aiWordFallback === 'boolean') {
              automaticAi = changes.aiWordFallback
            }
            if (changes.explanationLanguageSwitch !== undefined) {
              languageSwitch = changes.explanationLanguageSwitch
            }
            if (changes.explanationLanguage !== undefined) {
              language = changes.explanationLanguage
              const puts = ((
                self as unknown as Record<string, unknown>
              ).__enxPreferencePuts ??= []) as unknown[]
              puts.push(language)
            }
          }
          const off = { value: null, effective: false, editable: true }
          return new Response(
            JSON.stringify({
              aiWordFallback: automaticAi === undefined
                ? off
                : { value: automaticAi, effective: automaticAi, editable: true },
              aiWordFallbackNoticeAck: off,
              explanationLanguageSwitch: {
                value: languageSwitch,
                effective: languageSwitch ?? true,
                editable: true,
              },
              ...(language && { explanationLanguage: {
                value: language,
                effective: language,
                editable: true,
              } }),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (
          url.includes('/api/pronunciation/recording') ||
          url.includes('/api/anonymous/pronunciation/recording')
        ) {
          const posts = ((
            self as unknown as Record<string, unknown>
          ).__enxPronunciationPosts ??= []) as unknown[]
          posts.push({
            url,
            body: JSON.parse(String(init?.body ?? '{}')),
          })
          return new Response(
            JSON.stringify(
              pronunciationRecording
                ? { status: 'available', recording: pronunciationRecording }
                : { status: 'missing' }
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (url.includes('/api/me/review-words')) {
          const requests = ((
            self as unknown as Record<string, unknown>
          ).__enxReviewWordsRequests ??= []) as unknown[]
          requests.push({
            url,
            method: init?.method ?? 'GET',
            body: init?.body ?? null,
          })
          return new Response(JSON.stringify(reviewWords), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }

        if (url.includes('/api/dictionary/entries')) {
          const reads = ((
            self as unknown as Record<string, unknown>
          ).__enxDictionaryReads ??= []) as unknown[]
          const body = JSON.parse(String(init?.body ?? '{}'))
          reads.push({ method: init?.method, url, body })
          if (lookupDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, lookupDelayMs))
          }
          // Every attempt gets a 401, the force-refreshed replay included.
          // With Clerk signed in that replay carries a fresh token, so
          // makeApiRequest() in background.ts reports sessionUnverified.
          if (translateUnauthorized) {
            return new Response(JSON.stringify({ error: 'unauthorized' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          if (translateFails) {
            return new Response(
              JSON.stringify({ error: 'stubbed translate failure' }),
              { status: 500, headers: { 'Content-Type': 'application/json' } }
            )
          }
          // One found entry per requested word, as for a prefetch batch.
          const requested: string[] = body.words ?? [wordData.English]
          const refused = quotaRefusal(requested.length)
          if (refused) return refused
          // The answer follows the request-level language, else the stubbed
          // preference (ADR-129).
          const answered = body.explanationLanguage ?? language
          return new Response(
            JSON.stringify(
              requested.map(word => ({
                Word: word,
                Status: 'found',
                ...wordData,
                English: word,
                ...dictionaryEntries?.[word],
                ...(answered ? { ExplanationLanguage: answered } : {}),
              }))
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (url.includes('/api/me/word-lookups')) {
          const posts = ((
            self as unknown as Record<string, unknown>
          ).__enxWordLookupPosts ??= []) as unknown[]
          const body = JSON.parse(String(init?.body ?? '{}'))
          posts.push(body)
          if (lookupPostDelayMs)
            await new Promise(resolve => setTimeout(resolve, lookupPostDelayMs))
          if (lookupPostStatus !== 200) return quotaResponse(lookupPostStatus)
          const refused = quotaRefusal(1)
          if (refused) return refused
          return new Response(
            JSON.stringify({
              queryCount: wordData.LoadCount + 1,
              known: wordData.Known,
              ...(language ? { explanationLanguage: language } : {}),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (url.endsWith('/api/feedback') && init?.method === 'POST') {
          const posts = ((
            self as unknown as Record<string, unknown>
          ).__enxFeedbackPosts ??= []) as unknown[]
          posts.push(JSON.parse(String(init.body ?? '{}')))
          return new Response(
            JSON.stringify({ success: true, recorded: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        if (/\/api\/me\/words\/[^/]+\/known$/.test(url)) {
          return new Response(JSON.stringify({ ...wordData, Known: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }

        // ADR-090 e2e: count Side Panel translate POSTs the way word-lookups
        // are counted, so shared-history specs can assert one paid call.
        if (
          init?.method === 'POST' &&
          (url.includes('/api/translate/sentence-with-words') ||
            url.includes('/api/translate/word-in-context') ||
            url.includes('/api/translate/sentence'))
        ) {
          const posts = ((
            self as unknown as Record<string, unknown>
          ).__enxTranslatePosts ??= []) as { url: string; body: unknown }[]
          const body = JSON.parse(String(init.body ?? '{}'))
          posts.push({ url, body })
          if (
            holdSentenceTranslation &&
            url.includes('/api/translate/sentence') &&
            /\/api\/translate\/sentence(-with-words)?(\?|$)/.test(url)
          ) {
            await new Promise(() => {})
          }
          // The reply follows the request's explanationLanguage (ADR-146):
          // a Chinese translation for zh-Hans, an English restatement for en.
          // A request without one gets the default '译文'.
          const askedIn = body.explanationLanguage as string | undefined
          const sentenceText =
            askedIn === 'en' ? 'An English restatement.' : '译文'
          const answeredIn = askedIn ? { explanationLanguage: askedIn } : {}
          // ADR-023 Decision 9: one combined call glosses every absorbed word.
          if (url.includes('/api/translate/sentence-with-words')) {
            const words = (body.words ?? []) as { word: string }[]
            return new Response(
              JSON.stringify({
                chinese: sentenceText,
                ...answeredIn,
                words: words.map(w => ({
                  word: w.word,
                  chinese: `${w.word}义`,
                  why: '',
                })),
                ...sentenceReply,
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }
            )
          }
          if (url.includes('/api/translate/word-in-context')) {
            return new Response(JSON.stringify({ chinese: '语境', why: '' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify({
              chinese: sentenceText,
              ...answeredIn,
              ...sentenceReply,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }

        return realFetch(input, init)
      }
    },
    {
      wordData,
      dictionaryEntries: options.dictionaryEntries,
      reviewWords,
      holdSentenceTranslation,
      translateFails,
      translateUnauthorized,
      lookupDelayMs,
      lookupPostDelayMs,
      lookupPostStatus,
      dailyQuotaLeft,
      quotaUpgrade,
      explanationLanguage,
      aiWordFallback: options.aiWordFallback,
      sentenceReply,
      pronunciationRecording,
    }
  )
  return sw
}

/**
 * The review list mockBackendFetch answers by default: words spread over
 * every paragraph of test-page.html, so highlights reach each viewport edge,
 * plus `sailor` from body-paragraphs.html.
 */
export const FIXTURE_REVIEW_WORDS = [
  'software',
  'development',
  'complex',
  'planning',
  'execution',
  'developers',
  'performance',
  'scalability',
  'maintainability',
  'applications',
  'frameworks',
  'powerful',
  'robust',
  'technologies',
  'frontend',
  'interactive',
  'interfaces',
  'testing',
  'essential',
  'quality',
  'individual',
  'integration',
  'modules',
  'workflow',
  'continuous',
  'deployment',
  'reliably',
  'automated',
  'pipelines',
  'efficiency',
  'cloud',
  'computing',
  'infrastructure',
  'automatically',
  'demand',
  'available',
  'performant',
  'sailor',
]

/**
 * The GET /api/me/review-words requests the service worker sent under
 * mockBackendFetch, in order.
 */
export async function reviewWordsRequests(
  context: BrowserContext
): Promise<{ url: string; method: string; body: unknown }[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxReviewWordsRequests ??
        []) as { url: string; method: string; body: unknown }[]
  )
}

/**
 * The bodies of the POST /api/me/word-lookups requests the service worker
 * sent under mockBackendFetch, in order.
 */
export async function wordLookupPosts(
  context: BrowserContext
): Promise<unknown[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxWordLookupPosts ??
        []) as unknown[]
  )
}

/**
 * The bodies of the POST /api/feedback requests the service worker sent
 * under mockBackendFetch, in order.
 */
export async function feedbackPosts(
  context: BrowserContext
): Promise<unknown[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxFeedbackPosts ??
        []) as unknown[]
  )
}

/**
 * The POST /api/translate/* requests the service worker sent under
 * mockBackendFetch, in order (url + parsed body).
 */
export async function translatePosts(
  context: BrowserContext
): Promise<{ url: string; body: unknown }[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxTranslatePosts ??
        []) as { url: string; body: unknown }[]
  )
}

/**
 * The POST /api/[anonymous/]pronunciation/recording requests the service worker
 * sent under mockBackendFetch, in order (url + parsed body).
 */
export async function pronunciationPosts(
  context: BrowserContext
): Promise<{ url: string; body: unknown }[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxPronunciationPosts ??
        []) as { url: string; body: unknown }[]
  )
}

/**
 * Deterministic silent 8 kHz 8-bit mono PCM WAV buffer for Chromium media playback tests.
 */
export function makeSilentWav(durationSeconds = 2): Buffer {
  const sampleRate = 8000
  const dataSize = Math.max(800, Math.floor(sampleRate * durationSeconds))
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate, 28)
  buffer.writeUInt16LE(1, 32)
  buffer.writeUInt16LE(8, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  buffer.fill(0x80, 44)
  return buffer
}

export async function stubWikimediaAudio(
  context: BrowserContext,
  urlPattern = 'https://upload.wikimedia.org/**',
  durationSeconds = 2
): Promise<string[]> {
  const wav = makeSilentWav(durationSeconds)
  const mediaUrls: string[] = []
  await context.route(urlPattern, async route => {
    mediaUrls.push(route.request().url())
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: wav,
    })
  })
  return mediaUrls
}

export function fixturePronunciationRecording(
  url = 'https://upload.wikimedia.org/wikipedia/commons/e2e/sample.wav'
) {
  return {
    id: 2300,
    url,
    source: 'wikimedia-commons',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.wav',
    author: 'E2E Reader',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    credit: {
      display: {
        text: 'E2E Custom Credit',
        links: ['https://commons.wikimedia.org/wiki/User:E2EReader'],
      },
      creator: { text: 'E2E Reader' },
      source: { text: 'Own work' },
    },
  }
}

const AI_LOG = fileURLToPath(
  new URL('../test-results/servers/ai.log', import.meta.url)
)

/**
 * How many completions the fake AI provider has answered this run, optionally
 * only those for one feature (e.g. `word-definition`), read from its request
 * log. Throws rather than report 0 when the log can't be trusted: with
 * E2E_SERVER_LOGS=1 the server output bypasses the file, so any file there is
 * stale from an earlier run.
 */
export function aiCompletionCount(feature?: string): number {
  if (process.env.E2E_SERVER_LOGS === '1') {
    throw new Error(
      'aiCompletionCount reads test-results/servers/ai.log, which E2E_SERVER_LOGS=1 bypasses'
    )
  }
  if (!existsSync(AI_LOG)) {
    throw new Error(`The fake AI request log is missing: ${AI_LOG}`)
  }
  let count = 0
  for (const line of readFileSync(AI_LOG, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue
    const entry = JSON.parse(line) as { event?: string; feature?: string }
    if (entry.event !== 'completion') continue
    if (feature === undefined || entry.feature === feature) count++
  }
  return count
}

/**
 * Clear extension storage (logout)
 */
export async function clearStorage(page: Page) {
  // Only clear if chrome.storage is available (in extension context)
  await page.evaluate(() => {
    if (typeof chrome !== 'undefined' && chrome.storage) {
      return chrome.storage.local.clear()
    }
    return Promise.resolve()
  })
}

/** The explanation languages the worker saved through PUT /api/me/preferences. */
export async function preferencePuts(
  context: BrowserContext
): Promise<unknown[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxPreferencePuts ??
        []) as unknown[]
  )
}

/** The definitions reads (QUERY or its POST fallback) the worker sent. */
export async function dictionaryReads(
  context: BrowserContext
): Promise<unknown[]> {
  const [sw] = context.serviceWorkers()
  return sw.evaluate(
    () =>
      ((self as unknown as Record<string, unknown>).__enxDictionaryReads ??
        []) as unknown[]
  )
}

/**
 * Opens the Side Panel of the tab showing `pagePath` as an ordinary extension
 * tab (Playwright can't drive Chrome's real side panel) at
 * sidepanel.html?tabId=<page tab>.
 */
export async function openSidePanel(
  context: BrowserContext,
  extensionId: string,
  pagePath: string,
  // null keeps the browser's default viewport.
  viewport: { width: number; height: number } | null = {
    width: 360,
    height: 640,
  }
): Promise<Page> {
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extensionId}/popup.html`)
  const tabId = await panel.evaluate(
    async url => (await chrome.tabs.query({ url }))[0].id!,
    `${FIXTURE_ORIGIN}${pagePath}`
  )
  if (viewport) await panel.setViewportSize(viewport)
  await panel.goto(
    `chrome-extension://${extensionId}/sidepanel.html?tabId=${tabId}`
  )
  return panel
}

interface ReadingPositionPut {
  bookKey: string
  anchor: ReadingAnchor
  receivedAt: number
}

/** PUTs captured by the worker HTTP fixture, in request order. */
export async function readingPositionPuts(context: BrowserContext) {
  const [worker] = context.serviceWorkers()
  return worker.evaluate(() =>
    (self as unknown as { __enxPositionPuts: ReadingPositionPut[] }).__enxPositionPuts
  )
}

export async function readingPositionReads(context: BrowserContext) {
  const [worker] = context.serviceWorkers()
  return worker.evaluate(() =>
    (self as unknown as { __enxPositionReads: string[] }).__enxPositionReads
  )
}

async function legacyBookKey(context: BrowserContext) {
  const [worker] = context.serviceWorkers()
  const owner = await worker.evaluate(
    async key => (await chrome.storage.session.get(key))[key],
    ACCOUNT_SESSION_OWNER_KEY
  )
  expect(typeof owner).toBe('string')
  return { worker, key: storageKeyFor(owner as string) }
}

/** Fixtures for the legacy readers. Seed from the page fixture, independently of PUTs. */
export async function seedLegacyPosition(
  page: Page,
  bookKey: string,
  sentence: string,
  text = sentence
) {
  const { worker, key } = await legacyBookKey(page.context())
  const article = normalizeWhitespace(text)
  const anchor = buildReadingAnchor(article, article.indexOf(sentence), sentence,
    { sourceUrl: page.url(), title: await page.title() }, Date.now() - 10_000)
  if (!anchor) throw new Error('Invalid legacy position fixture')
  await worker.evaluate(async ({ key, bookKey, anchor }) => {
    const books = (await chrome.storage.local.get(key))[key] as UserBooks | undefined
    await chrome.storage.local.set({
      [key]: { books: { ...books?.books, [bookKey]: {
        ...books?.books[bookKey], position: anchor, touchedAt: anchor.occurredAt,
      } } },
    })
  }, { key, bookKey, anchor })
}

export async function readLegacyBook(context: BrowserContext, bookKey: string): Promise<BookRecord | undefined> {
  const { worker, key } = await legacyBookKey(context)
  return worker.evaluate(async ({ key, bookKey }) =>
    ((await chrome.storage.local.get(key))[key] as UserBooks | undefined)?.books[bookKey],
  { key, bookKey })
}
