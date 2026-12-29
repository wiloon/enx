/**
 * @jest-environment-options {"url": "https://standardebooks.org"}
 */

// Reading positions (ADR-081 Decision 3, #897): with learning mode on, a
// book with a position gets a corner prompt; clicking it scrolls to the
// sentence and marks it as the active sentence until the user next clicks or
// presses a key (ADR-084), without the side panel. These tests load the real
// content script against a jsdom page and a fake background.

import { buildReadingAnchor } from '@/lib/readingAnchor'
import type { ReadingAnchor } from '@/lib/readingPositions'
import { deferred } from '@/test/deferred'
import {
  clickWordIn as clickWord,
  installPageStubs,
  LIVE_ID,
  resetReadingPositionPage,
  loadContentScript as loadDriverScript,
  settle,
  signedInRecordingAccess,
  backgroundAnswer,
  type Send,
  textHolding,
  paginatedArticle,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

type Message = { type?: string; action?: string; bookKey?: string; offer?: string }

const BOOK = 'https://standardebooks.org/ebooks/austen/sense'
const PAGE_URL = BOOK + '?utm_source=feed#ch1'

const STORY = 'The reader turns another page of the long story. '.repeat(16)
const RESIDENCE =
  'Their estate was large, and their residence was at Norland Park, in the centre of their property.'

const page = (prelude = '') => `
  <article>
    <h1>Sense and Sensibility</h1>
    ${prelude}
    <p id="one">The family of Dashwood had long been settled in Sussex.   Their estate
      was large, and their residence was at <em>Norland Park</em>, in the centre of their property.</p>
    <p id="two">${STORY}</p>
  </article>`

const ARTICLE = `Sense and Sensibility The family of Dashwood had long been settled in Sussex. ${RESIDENCE} ${STORY.trim()}`

const anchorOf = (sentence: string): ReadingAnchor =>
  buildReadingAnchor(
    ARTICLE,
    ARTICLE.indexOf(sentence),
    sentence,
    { sourceUrl: BOOK, title: 'Sense and Sensibility' },
    1_600_000_000_000
  )!

let sent: Message[]
let stored: ReadingAnchor | null
let recordReply: unknown
let openReply: () => unknown
let resumeReply: () => unknown
let autoEnable: boolean
let reviewListReply: unknown

const respond = (message: Message & { word?: string }): unknown =>
  backgroundAnswer(message, {
    learningAccess: () => signedInRecordingAccess,
    getReviewWords: () => reviewListReply,
    openReadingPosition: () => openReply(),
    resumeReadingPosition: () => resumeReply(),
    recordReadingPosition: () => recordReply,
    shouldAutoEnable: () => ({ success: true, autoEnable }),
  })

let sendToContent: Send

const loadContentScript = async () => {
  sendToContent = await loadDriverScript()
}

const enable = async () => {
  await loadContentScript()
  expect(await sendToContent({ action: 'enxRun' })).toMatchObject({
    success: true,
  })
  await settle()
}

it.each(['wrong source', 'no roots'])('rejects a panel jump with %s', async reason => {
  document.body.innerHTML = page()
  await enable()
  if (reason === 'no roots') document.querySelector('article')!.remove()
  const anchor = anchorOf(RESIDENCE)
  if (reason === 'wrong source') anchor.sourceUrl = 'https://standardebooks.org/other'
  expect(await sendToContent({
    action: 'revealReadingAnchor', bookKey: BOOK, owner: 'user-a', anchor,
  })).toEqual({ success: false })
  expect(scrolled).toEqual([])
  expect(notice()).toBeNull()
})

it('reports the Tomeshelf book when its ID arrives after the generator', async () => {
  await loadContentScript()
  document.head.innerHTML = '<meta name="generator" content="tomeshelf 1.0">'
  await settle()
  sent.length = 0
  document.head.insertAdjacentHTML('beforeend', '<meta name="tomeshelf:book" content="my book">')
  await settle()
  expect(sent).toContainEqual({ type: 'readingDocumentChanged' })
  expect(await sendToContent({ action: 'getReadingDocument' })).toEqual({
    bookKey: 'https://standardebooks.org/?enx-tomeshelf-book=my+book',
    sourceUrl: BOOK,
  })
})

const prompt = () =>
  document
    .querySelector('.enx-reading-position-prompt')
    ?.shadowRoot?.querySelector<HTMLElement>(
      '[data-testid="reading-position-prompt"]'
    ) ?? null

const notice = () =>
  document
    .querySelector('.enx-reading-position-notice')
    ?.shadowRoot?.querySelector<HTMLElement>(
      '[data-testid="reading-position-notice"]'
    ) ?? null

const button = (name: RegExp) =>
  [...(prompt()?.querySelectorAll('button') ?? [])].find(b =>
    name.test(b.getAttribute('aria-label') ?? b.textContent ?? '')
  )!

// ADR-084: the jump marks the sentence with ADR-025's active-sentence highlight.
const flashed = () =>
  [...(CSS.highlights.get('enx-active-sentence') ?? [])] as Range[]

let scrolled: Element[]

installPageStubs()

beforeEach(() => {
  process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  stored = anchorOf(RESIDENCE)
  recordReply = { ok: true }
  autoEnable = false
  reviewListReply = { success: true, reviewWords: [] }
  openReply = () =>
    stored ? { ok: true, position: stored, offer: 'same-page-offer' } : { ok: true, position: null }
  resumeReply = () => ({ ok: true })
  scrolled = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this)
  }
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: (response: unknown) => void) => {
      sent.push(message)
      if (callback) {
        const reply = respond(message)
        if (reply instanceof Promise) void reply.then(callback)
        else callback(reply)
      }
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  window.history.replaceState({}, '', PAGE_URL)
  document.head.innerHTML = ''
  document.title = 'Sense and Sensibility'
  document.body.innerHTML = page()
  jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
})

afterEach(resetReadingPositionPage)

describe('the reading position prompt', () => {
  it('discards a pending click when the article is replaced', async () => {
    const pending = deferred<{ ok: boolean }>()
    resumeReply = () => pending.promise
    await enable()
    button(/continue reading/i).click()
    expect(sent).toContainEqual({ type: 'resumeReadingPosition', offer: 'same-page-offer' })
    document.querySelector('article')!.outerHTML = page()
    pending.resolve({ ok: true })
    await settle()
    expect(scrolled).toEqual([])
    expect(flashed()).toEqual([])
  })

  it('names the chapter and asks the background to resume its offer', async () => {
    openReply = () => ({
      ok: true,
      position: { ...stored, sourceUrl: BOOK + '/text/chapter-5' },
      offer: 'chapter-offer',
      chapter: true,
    })
    await enable()
    expect(prompt()?.textContent).toContain('Chapter 5')
    button(/continue reading/i).click()
    expect(sent).toContainEqual({ type: 'resumeReadingPosition', offer: 'chapter-offer' })
    expect(scrolled).toEqual([])
  })

  it.each([true, false])('reveals only on article readiness (site grant: %s)', async granted => {
    autoEnable = granted
    openReply = () => {
      openReply = () => ({ ok: true, position: null })
      return { ok: true, position: stored, reveal: true }
    }
    await loadContentScript()
    await settle()
    if (!granted) {
      expect(sent.some(m => m.type === 'openReadingPosition')).toBe(false)
      expect(scrolled).toEqual([])
      await sendToContent({ action: 'enxRun' })
      await settle()
    }
    expect(prompt()).toBeNull()
    expect(scrolled).toEqual([document.querySelector('#one')])
    expect(flashed()).toHaveLength(1)
    await sendToContent({ action: 'enxRun' })
    await settle()
    expect(scrolled).toHaveLength(1)
  })

  it.each([
    ['lookup-failed', { success: false, error: 'boom' }],
    [
      'rate-limited',
      { success: false, status: 429, code: 'too_many_requests', retryAfterMs: 1 },
    ],
  ])('reveals the destination before manual enable returns with %s', async (reason, reply) => {
    const destination = BOOK + '/text/chapter-5'
    window.history.replaceState({}, '', destination)
    document.querySelector('article')!.setAttribute('epub:type', 'bodymatter')
    reviewListReply = reply
    const position = { ...anchorOf(RESIDENCE), sourceUrl: destination }
    openReply = () => new Promise(resolve => {
      setTimeout(() => resolve({ ok: true, position, reveal: true }), 0)
    })

    await loadContentScript()
    expect(await sendToContent({ action: 'enxRun' })).toMatchObject({
      success: false,
      reason,
    })

    expect(sent).toContainEqual({ type: 'openReadingPosition', bookKey: BOOK + '/text', owner: 'user-a' })
    expect(sent).not.toContainEqual({ type: 'clearReadingPositionHandoff' })
    expect(prompt()).toBeNull()
    expect(scrolled).toEqual([document.querySelector('#one')])
    expect(flashed()).toHaveLength(1)
  })

  it('clears the handoff when automatic article startup fails', async () => {
    autoEnable = true
    document.body.innerHTML = ''
    await loadContentScript()
    await settle()
    expect(sent).toContainEqual({ type: 'clearReadingPositionHandoff' })
    expect(sent.some(m => m.type === 'openReadingPosition')).toBe(false)
    expect(prompt()).toBeNull()
  })

  it('asks for the book’s position when learning mode turns on and shows the sentence’s start', async () => {
    await enable()

    expect(sent).toContainEqual({ type: 'openReadingPosition', bookKey: BOOK, owner: 'user-a' })
    expect(prompt()).not.toBeNull()
    expect(prompt()!.textContent).toContain('Their estate was large')
  })

  it('shows nothing for a book with no position', async () => {
    stored = null
    await enable()

    expect(prompt()).toBeNull()
  })

  it('shows nothing while signed out', async () => {
    openReply = () => ({ ok: false, code: 'signed-out' })
    await enable()

    expect(prompt()).toBeNull()
  })

  it('asks for nothing before learning mode is on', async () => {
    await loadContentScript()
    await settle()

    expect(sent.some(m => m.type === 'openReadingPosition')).toBe(false)
    expect(prompt()).toBeNull()
  })

  it('hides when dismissed, without scrolling or flashing', async () => {
    await enable()

    button(/dismiss/i).click()
    await settle()

    expect(prompt()).toBeNull()
    expect(scrolled).toEqual([])
    expect(flashed()).toEqual([])
  })

  it('jumps to the sentence and highlights it on click, leaving the side panel closed', async () => {
    await enable()
    const before = sent.length

    button(/continue reading/i).click()
    await settle()

    expect(prompt()).toBeNull()
    expect(flashed()).toHaveLength(1)
    expect(flashed()[0].toString().replace(/\s+/g, ' ')).toBe(RESIDENCE)
    expect(scrolled).toEqual([document.querySelector('#one')])
    expect(sent.slice(before)).toEqual([{ type: 'resumeReadingPosition', offer: 'same-page-offer' }])
    expect(chrome.sidePanel.open).not.toHaveBeenCalled()
  })

  it('marks no clicked word, since the jump has none (ADR-085)', async () => {
    await enable()

    button(/continue reading/i).click()
    await settle()

    expect(flashed()).toHaveLength(1)
    expect(CSS.highlights.has('enx-clicked-word')).toBe(false)
  })

  it('keeps the sentence highlighted until the user next clicks (ADR-084)', async () => {
    jest.useFakeTimers()
    try {
      const fakeSettle = async () => {
        for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(1)
      }
      await loadContentScript()
      const done = sendToContent({ action: 'enxRun' })
      await fakeSettle()
      await done
      await fakeSettle()

      button(/continue reading/i).click()
      await fakeSettle()
      await jest.advanceTimersByTimeAsync(60_000)
      expect(flashed()).toHaveLength(1)

      document.body.click()
      expect(flashed()).toEqual([])
    } finally {
      jest.useRealTimers()
    }
  })

  it('clears the jump highlight on a key press (ADR-084)', async () => {
    await enable()
    button(/continue reading/i).click()
    await settle()
    expect(flashed()).toHaveLength(1)

    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    await settle()
    expect(flashed()[0].toString().replace(/\s+/g, ' ')).toBe(RESIDENCE)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(flashed()).toEqual([])
  })

  it('restores the resume sentence after a resize without sending background activity', async () => {
    const restoreLayout = paginatedArticle()
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
      'enx-word-highlight-enabled': false,
    })
    try {
      await enable()
      button(/continue reading/i).click()
      await settle()
      expect(flashed()).toHaveLength(1)
      const before = sent.slice()
      const oldRange = flashed()[0]
      const text = textHolding('#one', 'residence')
      text.replaceWith(document.createTextNode(text.data))
      window.dispatchEvent(new Event('resize'))
      await new Promise(resolve => requestAnimationFrame(resolve))
      await settle()
      expect(flashed()[0]).not.toBe(oldRange)
      expect(flashed()[0].toString().replace(/\s+/g, ' ')).toBe(RESIDENCE)
      expect(CSS.highlights.has('enx-clicked-word')).toBe(false)
      expect(sent).toEqual(before)
    } finally {
      restoreLayout()
    }
  })

  it('finds a repeated sentence by its context after the page changed', async () => {
    const repeated = 'The reader turns another page of the long story.'
    // The last of sixteen repeats: every later repeat's context matches as
    // well, so the one nearest the old offset must win.
    const offset = ARTICLE.lastIndexOf(repeated)
    stored = buildReadingAnchor(
      ARTICLE,
      offset,
      repeated,
      { sourceUrl: BOOK, title: 'Sense and Sensibility' },
      1
    )
    document.body.innerHTML = page('<p id="preface">A new preface.</p>')
    await enable()

    button(/continue reading/i).click()
    await settle()

    const story = textHolding('#two', repeated)
    expect(flashed()).toHaveLength(1)
    expect(flashed()[0].startContainer).toBe(story)
    expect(flashed()[0].startOffset).toBe(story.data.lastIndexOf(repeated))
  })

  it('scrolls near where an absent sentence was and says it was not found', async () => {
    stored = {
      ...anchorOf(RESIDENCE),
      sentence: 'A sentence the page no longer has.',
      before: '',
      after: '',
      offset: Math.round(ARTICLE.length * 0.9),
      articleLength: ARTICLE.length,
    }
    await enable()

    button(/continue reading/i).click()
    await settle()

    expect(flashed()).toEqual([])
    expect(scrolled).toEqual([document.querySelector('#two')])
    expect(notice()?.textContent).toMatch(/couldn.t find/i)
  })

  it('removes the not-found notice when learning mode turns off', async () => {
    stored = {
      ...anchorOf(RESIDENCE),
      sentence: 'A sentence the page no longer has.',
      before: '',
      after: '',
      offset: 0,
      articleLength: ARTICLE.length,
    }
    await enable()
    button(/continue reading/i).click()
    await settle()
    expect(notice()).not.toBeNull()

    await sendToContent({ action: 'enxStop' })

    expect(notice()).toBeNull()
  })

  it('hides once a new sentence on this page becomes the position', async () => {
    await enable()
    expect(prompt()).not.toBeNull()

    await clickWord('#one', 'Dashwood')

    expect(sent.some(m => m.type === 'recordReadingPosition')).toBe(true)
    expect(prompt()).toBeNull()
  })

  it('hides when learning mode turns off', async () => {
    await enable()

    await sendToContent({ action: 'enxStop' })

    expect(prompt()).toBeNull()
  })
})

describe('a reading position that is not saved', () => {
  it('ignores a failed write reply after the page account is invalidated', async () => {
    stored = null
    const pending = deferred<{ ok: false; code: string }>()
    recordReply = pending.promise
    await enable()
    await clickWord('#one', 'Dashwood')
    expect(sent.some(message => message.type === 'recordReadingPosition')).toBe(true)

    await sendToContent({ action: 'accountChanged' })
    pending.resolve({ ok: false, code: 'write-failed' })
    await settle()

    expect(notice()).toBeNull()
  })

  it('says so once per page session, never that it was saved', async () => {
    stored = null
    recordReply = { ok: false, code: 'storage-full' }
    await enable()

    await clickWord('#one', 'Dashwood')
    expect(notice()?.textContent).toMatch(/wasn.t saved/i)

    notice()!.querySelector('button')!.click()
    await settle()
    expect(notice()).toBeNull()

    recordReply = { ok: false, code: 'write-failed' }
    await clickWord('#one', 'residence')
    expect(notice()).toBeNull()
  })

  it('says nothing when the write succeeds', async () => {
    stored = null
    await enable()

    await clickWord('#one', 'Dashwood')

    expect(notice()).toBeNull()
  })
})

describe('with automatic reading positions disabled', () => {
  it('skips openReadingPosition and clearReadingPositionHandoff and shows no resume prompt', async () => {
    delete process.env.VITE_READING_POSITIONS_ENABLED
    await enable()
    expect(prompt()).toBeNull()
    expect(sent.filter(m => m.type === 'openReadingPosition')).toEqual([])

    document.body.innerHTML = ''
    expect(await sendToContent({ action: 'enxRun' })).toMatchObject({
      success: false,
      reason: 'no-words',
    })
    expect(sent.filter(m => m.type === 'clearReadingPositionHandoff')).toEqual([])
  })
})
