// ADR-095 / #1187: learning mode and click-to-lookup in a browser that never
// signed in. The real content script runs against a jsdom page, and its
// messages go through the real background handlers.

import { HOVER_SENTENCE_TRANSLATE_KEY } from '@/config/preferences'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import { deferred } from '@/test/deferred'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')
jest.mock('@/lib/auth/selectWorkerAuth', () =>
  jest.requireActual('@/test/fakeWorkerAuth')
)

import { createClient, fakeSession } from '@/test/fakeWorkerAuth'
import { __resetClerkClientCacheForTests } from '@/background/background'
import type { AuthClient } from '@/lib/auth/types'
import {
  clickWord as pageClickWord,
  installPageStubs,
  loadContentScript as loadDriverScript,
  settle,
  silenceConsole,
  underlined,
} from '@/test/contentPageDriver'

type Message = { type?: string; action?: string }
type Callback = (response: unknown) => void
type Listener = (
  request: unknown,
  sender: unknown,
  sendResponse: Callback
) => unknown

const background = (chrome.runtime.onMessage.addListener as jest.Mock).mock
  .calls[0][0] as Listener

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const ARTICLE_TEXT =
  'The quick fox jumps over the lazy dog while the patient reader keeps ' +
  'reading this paragraph about animals.'
const SAVE_PROMPT = 'Sign in to unlock more features.'
const NOT_FOUND = 'No definition found. Sign in to get an AI explanation.'
const LIMIT =
  "You've reached today's limit for lookups without an account. Sign in to keep going."
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ANONYMOUS_PATH = '/api/anonymous/dictionary/entry'
const FOX_FOUND = {
  Word: 'fox',
  Status: 'found',
  Id: 'w-fox',
  English: 'fox',
  Pronunciation: 'fɒks',
  Chinese: 'n. 狐狸',
}

const signedOut: AuthClient = {
  hasSession: () => false,
  classifySession: async () => 'absent',
  subject: () => null,
  getToken: async () => null,
}

let sent: Message[]
type AnonymousAnswer = { status: number; body: unknown }
type AnonymousRequest = { word: string; explanationLanguage?: string }
let anonymous: (
  request: AnonymousRequest
) => AnonymousAnswer | Promise<AnonymousAnswer>
let localStorage: Record<string, unknown>
let sessionStorage: Record<string, unknown>
let tracker: typeof import('@/content/readingTracker')

const jsonResponse = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  statusText: 'OK',
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
})

const BACKGROUND_TYPES = new Set([
  'learningAccess',
  'getAnonymousEntry',
  'getOneWord',
  'getReviewWords',
  'recordWordLookup',
  'prefetchDefinitions',
  'markKnown',
])
const canned = (message: Message): unknown =>
  message.type === 'shouldAutoEnable'
    ? { success: true, autoEnable: false }
    : { success: true }

const loadContentScript = () =>
  loadDriverScript({}, async () => {
    tracker = await import('@/content/readingTracker')
  })

const fetches = () =>
  (global.fetch as jest.Mock).mock.calls as [string, RequestInit][]
const anonymousFetches = () =>
  fetches().filter(([url]) => url.endsWith(ANONYMOUS_PATH))
const headersOf = (init: RequestInit) =>
  (init.headers ?? {}) as Record<string, string>
const paragraph = () =>
  document.querySelector('article p, #enx-reader-article p')!
const overlays = () => document.querySelectorAll('#enx-anchored-overlay')
const inPopover = (testId: string) =>
  overlays()[0]?.shadowRoot?.querySelector(`[data-testid="${testId}"]`) ?? null
const clickWord = (word: string) => pageClickWord(paragraph(), word)
const clickFox = () => clickWord('fox')

installPageStubs()

beforeEach(() => {
  silenceConsole()
  sent = []
  localStorage = {}
  sessionStorage = {}
  createClient.mockImplementation(async () => signedOut)
  anonymous = () => ({ status: 200, body: FOX_FOUND })
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith(ANONYMOUS_PATH)) {
      const { status, body } = await anonymous(JSON.parse(String(init?.body)))
      return jsonResponse(status, body)
    }
    return jsonResponse(200, { success: true, data: [] })
  }) as unknown as typeof fetch
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      if (!callback) return Promise.resolve()
      if (message.type && BACKGROUND_TYPES.has(message.type)) {
        background(message, {}, callback)
      } else callback(canned(message))
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) => ({ [key]: localStorage[key] })
  )
  ;(chrome.storage.local.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => {
      Object.assign(localStorage, items)
    }
  )
  ;(chrome.storage.session.get as jest.Mock).mockImplementation(
    async (key: string) => ({ [key]: sessionStorage[key] })
  )
  ;(chrome.storage.session.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => {
      Object.assign(sessionStorage, items)
    }
  )
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }])
  ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
  __resetClerkClientCacheForTests()
  window.history.replaceState({}, '', '/')
  document.head.innerHTML = ''
  document.body.innerHTML = `<article><p>${ARTICLE_TEXT}</p></article>`
  delete document.documentElement.dataset.enxLookedUp
})

afterEach(async () => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  const { config } = await import('@/config/env')
  Object.assign(config, {
    rssxOrigins: [],
    uiOrigins: ['http://localhost:3000'],
  })
  jest.restoreAllMocks()
})

const selectText = async (from: string, to: string) => {
  const text = paragraph().firstChild as Text
  const range = document.createRange()
  range.setStart(text, text.data.indexOf(from))
  range.setEnd(text, text.data.indexOf(to) + to.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  paragraph().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await settle()
}

const clickSelectionButton = async () => {
  const button = document.querySelector('.enx-selection-translate-button')
  expect(button).not.toBeNull()
  button!.shadowRoot!.querySelector('button')!.click()
  await settle()
}

const startReading = async () => {
  const send = await loadContentScript()
  const reply = await send({ action: 'enxRun' })
  showAllObserved()
  await settle()
  return { send, reply }
}

const expectNoAccountTraffic = () => {
  for (const [, init] of fetches()) {
    expect(headersOf(init)).not.toHaveProperty('Authorization')
  }
  expect(fetches().map(([url]) => url)).toEqual(
    anonymousFetches().map(([url]) => url)
  )
  // No session broadcast reached any tab, and the badge shows no `!`.
  expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  expect(sent).not.toContainEqual(
    expect.objectContaining({
      type: 'learningModeStatus',
      status: expect.objectContaining({ status: 'error' }),
    })
  )
}

describe('anonymous mode: signed out in a browser that never signed in', () => {
  it('turns learning mode on without the review list or the reading tracker', async () => {
    const { send, reply } = await startReading()

    expect(reply).toMatchObject({ success: true, completed: true, currentness: 'current' })
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: true,
    })
    expect(tracker.__currentSessionForTests()).toBeNull()
    expectNoAccountTraffic()
  })

  it('shows the definition with the sign-in line and no count or Know It', async () => {
    await startReading()

    await clickFox()

    expect(overlays()).toHaveLength(1)
    expect(inPopover('word-popover-content')).toHaveTextContent('noun 狐狸')
    expect(inPopover('word-popover-anonymous')).toHaveTextContent(SAVE_PROMPT)
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-muted')
    expect(inPopover('word-popover-anonymous-sign-in')).toHaveClass(
      'text-brand'
    )
    expect(inPopover('word-popover-mark-known')).toBeNull()
    expect(inPopover('word-popover-header')).not.toHaveTextContent(/\d/)

    // Enter does not mark the word known.
    const card = inPopover('word-popover-header')!.parentElement!
    card.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    await settle()
    expect(sent.filter(m => m.type === 'markKnown')).toEqual([])

    ;(inPopover('word-popover-anonymous-sign-in') as HTMLButtonElement).click()
    expect(sent).toContainEqual({ action: 'openWebSignIn' })

    // Nothing is recorded, underlined or kept for the word.
    expect(sent.filter(m => m.type === 'recordWordLookup')).toEqual([])
    expect(sent.filter(m => m.type === 'recordPageWordLookup')).toEqual([])
    expect(underlined()).toEqual([])
    expectNoAccountTraffic()
  })

  it('sends the same device id on every lookup, and a new request for a repeat word', async () => {
    await startReading()

    await clickFox()
    await clickFox()

    const sentIds = anonymousFetches().map(
      ([, init]) => headersOf(init)['X-Enx-Device-Id']
    )
    expect(sentIds).toHaveLength(2)
    expect(sentIds[0]).toMatch(UUID)
    expect(sentIds[1]).toBe(sentIds[0])
    expect(anonymousFetches()[0][1].body).toBe(JSON.stringify({ word: 'fox' }))
  })

  it('shows not-found with Sign in and no AI lookup', async () => {
    anonymous = () => ({
      status: 200,
      body: { Word: 'fox', Status: 'not_found' },
    })
    await startReading()

    await clickFox()

    expect(inPopover('word-popover-anonymous')).toHaveTextContent(NOT_FOUND)
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-warning-muted')
    expect(inPopover('word-popover-ai-lookup')).toBeNull()
    expect(sent.filter(m => m.type === 'defineWordWithAI')).toEqual([])
  })

  it("shows the daily limit's message with Sign in", async () => {
    anonymous = () => ({
      status: 429,
      body: { code: 'anonymous_lookup_limit_exceeded', message: LIMIT },
    })
    await startReading()

    await clickFox()

    expect(inPopover('word-popover-anonymous')).toHaveTextContent(LIMIT)
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-warning-muted')
    expectNoAccountTraffic()
  })

  it('shows the normal signed-out prompt when anonymous lookups are off', async () => {
    anonymous = () => ({
      status: 403,
      body: { code: 'anonymous_lookup_disabled' },
    })
    const { send } = await startReading()

    await clickFox()

    expect(inPopover('word-popover-signed-out')).toHaveClass('bg-warning-muted')
    expect(inPopover('word-popover-anonymous')).toBeNull()
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: true,
    })
    expectNoAccountTraffic()
  })
})

describe('anonymous 中 / EN switch (ADR-129 Decision 4)', () => {
  // enx-api/middleware/ratelimit.go RateLimitedMessage
  const RATE_MESSAGE =
    'Too many requests. Please slow down and try again in a moment.'
  const found = (word: string, language: 'en' | 'zh-Hans', text?: string) => ({
    status: 200,
    body: {
      Word: word,
      Status: 'found',
      English: word,
      Pronunciation: 'p',
      ExplanationLanguage: language,
      ...(language === 'en'
        ? { Senses: [{ pos: 'n', gloss: text ?? `${word} in en` }] }
        : { Chinese: text ?? `${word} in zh` }),
    },
  })
  const miss = (word: string, language: 'en' | 'zh-Hans') => ({
    status: 200,
    body: { Word: word, Status: 'not_found', ExplanationLanguage: language },
  })
  const answerByLanguage = (request: AnonymousRequest) =>
    found(request.word, (request.explanationLanguage as 'en') ?? 'en')
  const requests = () =>
    anonymousFetches().map(([, init]) => JSON.parse(String(init.body)))
  const switchButton = (name: 'English' | 'Simplified Chinese') =>
    overlays()[0]?.shadowRoot?.querySelector(
      `button[aria-label="${name}"]`
    ) as HTMLButtonElement | null
  const choose = async (name: 'English' | 'Simplified Chinese') => {
    switchButton(name)!.click()
    await settle()
  }

  it('shows the language the answer names as the pressed button', async () => {
    anonymous = answerByLanguage
    await startReading()
    await clickFox()
    expect(switchButton('English')).toHaveAttribute('aria-pressed', 'true')
    expect(switchButton('Simplified Chinese')).toHaveAttribute(
      'aria-pressed',
      'false'
    )

    anonymous = request => found(request.word, 'zh-Hans')
    await clickFox()
    expect(switchButton('Simplified Chinese')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it.each([
    ['English', 'fox in en'],
    ['Simplified Chinese', 'fox in zh'],
  ] as const)(
    'restores the %s definition after signed-out feedback',
    async (language, definition) => {
      anonymous = answerByLanguage
      await startReading()
      await clickFox()
      if (language === 'Simplified Chinese') await choose(language)
      expect(inPopover('word-popover-content')).toHaveTextContent(definition)
      const before = sent.length
      ;(inPopover('word-popover-report') as HTMLButtonElement).click()
      await settle()
      const root = overlays()[0].shadowRoot!
      expect(
        root.querySelector('a[href="mailto:support@catglish.com"]')
      ).toHaveTextContent('support@catglish.com')
      expect(sent.slice(before)).toEqual([])
      const signIn = Array.from(root.querySelectorAll('button')).find(
        button => button.textContent === 'Sign in'
      )!
      signIn.click()
      expect(sent.slice(before)).toEqual([{ action: 'openWebSignIn' }])
      root
        .querySelector<HTMLButtonElement>('button[aria-label="Back"]')!
        .click()
      await settle()
      expect(inPopover('word-popover-content')).toHaveTextContent(definition)
      expect(switchButton(language)).toHaveAttribute('aria-pressed', 'true')
      expect(sent.slice(before)).toEqual([{ action: 'openWebSignIn' }])
    }
  )

  it('re-requests once in the chosen language, and the next word and only that page visit follow it', async () => {
    anonymous = answerByLanguage
    await startReading()
    await clickFox()
    expect(requests()).toEqual([{ word: 'fox' }])

    await choose('Simplified Chinese')

    expect(requests()).toEqual([
      { word: 'fox' },
      { word: 'fox', explanationLanguage: 'zh-Hans' },
    ])
    expect(inPopover('word-popover-content')).toHaveTextContent('fox in zh')
    expect(switchButton('Simplified Chinese')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(inPopover('word-popover-anonymous')).toHaveTextContent(SAVE_PROMPT)
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-muted')
    expect(inPopover('word-popover-anonymous-sign-in')).toHaveClass(
      'text-brand'
    )

    await clickWord('lazy')
    expect(requests()[2]).toEqual({
      word: 'lazy',
      explanationLanguage: 'zh-Hans',
    })

    // A reload: a fresh content script goes back to inference.
    ;(chrome.runtime as { id?: string }).id = undefined
    document.dispatchEvent(new Event(STAND_DOWN_EVENT))
    ;(chrome.runtime as { id?: string }).id = LIVE_ID
    await startReading()
    await clickFox()
    expect(requests()[3]).toEqual({ word: 'fox' })
  })

  it('keeps the response language and the other button on a miss, with no AI offer', async () => {
    const expectMiss = (
      name: 'English' | 'Simplified Chinese',
      dataset: string
    ) => {
      expect(inPopover('word-popover-anonymous')).toHaveTextContent(NOT_FOUND)
      expect(inPopover('word-popover-anonymous')).toHaveClass(
        'bg-warning-muted'
      )
      expect(inPopover('word-popover-ai-lookup')).toBeNull()
      expect(switchButton(name)).toHaveAttribute('aria-pressed', 'true')
      expect(
        overlays()[0]?.shadowRoot?.querySelector(
          'a[aria-label="Open in Cambridge Dictionary"]'
        )
      ).toHaveAttribute(
        'href',
        `https://dictionary.cambridge.org/search/direct/?datasetsearch=${dataset}&q=fox`
      )
    }

    anonymous = request => miss(request.word, 'en')
    await startReading()

    await clickFox()

    expectMiss('English', 'english')
    expect(switchButton('Simplified Chinese')).not.toBeDisabled()

    anonymous = request => miss(request.word, 'zh-Hans')
    await choose('Simplified Chinese')
    expect(requests()[1]).toEqual({
      word: 'fox',
      explanationLanguage: 'zh-Hans',
    })
    expectMiss('Simplified Chinese', 'english-chinese-simplified')

    anonymous = request => miss(request.word, 'en')
    await choose('English')
    expect(requests()[2]).toEqual({ word: 'fox', explanationLanguage: 'en' })
    expectMiss('English', 'english')
  })

  it('disables the switch while a lookup is pending', async () => {
    const first = deferred<AnonymousAnswer>()
    anonymous = () => first.promise
    await startReading()
    await clickFox()
    expect(switchButton('English')).toBeDisabled()
    expect(switchButton('Simplified Chinese')).toBeDisabled()

    first.resolve(found('fox', 'en'))
    await settle()
    expect(switchButton('Simplified Chinese')).not.toBeDisabled()

    const second = deferred<AnonymousAnswer>()
    anonymous = () => second.promise
    await choose('Simplified Chinese')
    expect(switchButton('English')).toBeDisabled()
    expect(switchButton('Simplified Chinese')).toBeDisabled()
    second.resolve(found('fox', 'zh-Hans'))
    await settle()
    expect(switchButton('English')).not.toBeDisabled()
  })

  it('drops a switch response that arrives after another word was opened', async () => {
    const stale = deferred<AnonymousAnswer>()
    anonymous = request =>
      request.explanationLanguage === 'zh-Hans' && request.word === 'fox'
        ? stale.promise
        : answerByLanguage(request)
    await startReading()
    await clickFox()
    await choose('Simplified Chinese')

    await clickWord('lazy')
    expect(requests()[2]).toEqual({
      word: 'lazy',
      explanationLanguage: 'zh-Hans',
    })
    stale.resolve(found('fox', 'zh-Hans', 'STALE FOX'))
    await settle()

    expect(overlays()).toHaveLength(1)
    expect(inPopover('word-popover-content')).toHaveTextContent('lazy in zh')
    expect(inPopover('word-popover-content')).not.toHaveTextContent('STALE FOX')
  })

  it('shows no save control and sends no preferences request', async () => {
    anonymous = answerByLanguage
    await startReading()
    await clickFox()
    await choose('Simplified Chinese')

    expect(overlays()[0].shadowRoot!.textContent).not.toContain(
      'Always explain'
    )
    expectNoAccountTraffic()
    expect(fetches().some(([url]) => url.includes('preferences'))).toBe(false)
    expect(
      sent.filter(
        m => m.type === 'getPreferences' || m.type === 'updatePreferences'
      )
    ).toEqual([])
  })

  it('shows the limit notice for a switch refused by the daily limit', async () => {
    anonymous = request =>
      request.explanationLanguage
        ? {
            status: 429,
            body: { code: 'anonymous_lookup_limit_exceeded', message: LIMIT },
          }
        : found(request.word, 'en')
    await startReading()
    await clickFox()

    await choose('Simplified Chinese')

    expect(inPopover('word-popover-anonymous')).toHaveTextContent(LIMIT)
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-warning-muted')
  })

  it('shows the request-rate error for a switch refused by the IP rate limit', async () => {
    anonymous = request =>
      request.explanationLanguage
        ? {
            status: 429,
            body: { code: 'too_many_requests', message: RATE_MESSAGE },
          }
        : found(request.word, 'en')
    await startReading()
    await clickFox()

    await choose('Simplified Chinese')

    expect(inPopover('word-popover-error')).toHaveTextContent(RATE_MESSAGE)
    expect(inPopover('word-popover-anonymous')).toBeNull()
  })
})

describe('signed out in a browser that has signed in before', () => {
  it('fails as today, with no anonymous request', async () => {
    localStorage['enx-ever-signed-in'] = true
    const { reply } = await startReading()

    expect(reply).toMatchObject({ success: false, reason: 'session-expired' })
    await clickFox()
    expect(anonymousFetches()).toEqual([])
  })
})

describe('a sign-in sets the flag', () => {
  it('keeps a signed-out browser out of anonymous mode once it has signed in', async () => {
    createClient.mockImplementation(async () =>
      fakeSession('user-a', async () => 'token')
    )
    await startReading()
    expect(localStorage['enx-ever-signed-in']).toBe(true)
  })
})

describe('account-owned triggers in anonymous mode', () => {
  // The reader never signed in, so the prompt says what signing in adds,
  // not that a session ended.
  const expectSentencePrompt = () => {
    expect(inPopover('word-popover-anonymous')?.textContent).toContain(
      'Sign in to translate sentences and phrases.'
    )
    expect(inPopover('word-popover-signed-out')).toBeNull()
    expect(inPopover('word-popover-anonymous')).toHaveClass('bg-warning-muted')
  }

  it('preserves the displayed definition on repeated Translate sentence clicks', async () => {
    await startReading()
    await clickFox()
    expect(inPopover('word-popover-anonymous')).toHaveTextContent(SAVE_PROMPT)
    const before = sent.length
    const beforeFetch = fetches().length
    for (let click = 0; click < 2; click++) {
      ;(
        inPopover('word-popover-sentence-translation') as HTMLButtonElement
      ).click()
      await settle()
      expect(inPopover('word-popover-header')).toHaveTextContent('fox')
      expect(inPopover('word-popover-header')).toHaveTextContent('fɒks')
      expect(inPopover('word-popover-content')).toHaveTextContent('noun 狐狸')
      expect(
        overlays()[0].shadowRoot!.querySelector(
          'button[aria-label="Simplified Chinese"]'
        )
      ).toHaveAttribute('aria-pressed', 'true')
      expect(inPopover('word-popover-report')).toBeVisible()
      expect(inPopover('word-popover-anonymous')).toHaveTextContent(
        'Sign in to translate sentences and phrases.'
      )
      expect(inPopover('word-popover-anonymous')).toHaveClass('bg-muted')
      expect(inPopover('word-popover-signed-out')).toBeNull()
    }
    expect(sent.slice(before)).toEqual([])
    expect(fetches()).toHaveLength(beforeFetch)
    ;(inPopover('word-popover-anonymous-sign-in') as HTMLButtonElement).click()
    expect(sent).toContainEqual({ action: 'openWebSignIn' })
  })

  it('uses the warning prompt during a pending language switch', async () => {
    const pending = deferred<AnonymousAnswer>()
    anonymous = request =>
      request.explanationLanguage
        ? pending.promise
        : { status: 200, body: FOX_FOUND }
    await startReading()
    await clickFox()
    const english = overlays()[0].shadowRoot!.querySelector<HTMLButtonElement>(
      'button[aria-label="English"]'
    )!
    english.click()
    await settle()
    expect(english).toBeDisabled()
    ;(
      inPopover('word-popover-sentence-translation') as HTMLButtonElement
    ).click()
    await settle()
    expectSentencePrompt()
    expect(inPopover('word-popover-header')).not.toHaveTextContent('fɒks')
    expect(inPopover('word-popover-report')).toBeNull()
    pending.resolve({ status: 200, body: FOX_FOUND })
    await settle()
  })

  it('shows Sign in in the anchored overlay for a selection, with no panel request', async () => {
    const { send } = await startReading()
    await selectText('quick', 'jumps')
    await clickSelectionButton()

    expect(sent.filter(m => m.type === 'openSentencePanel')).toEqual([])
    expectSentencePrompt()
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: true,
    })
  })

  it('shows Sign in for a selected sentence, with no panel request', async () => {
    await startReading()

    await selectText('The', 'animals.')
    await clickSelectionButton()

    expect(sent.filter(m => m.type === 'openSentencePanel')).toEqual([])
    expectSentencePrompt()
  })

  it('shows Sign in for the hover button, with no panel request', async () => {
    localStorage[HOVER_SENTENCE_TRANSLATE_KEY] = true
    await startReading()
    const text = paragraph().firstChild!
    ;(
      document as unknown as {
        caretPositionFromPoint: (x: number, y: number) => unknown
      }
    ).caretPositionFromPoint = () => ({
      offsetNode: text,
      offset: text.textContent!.indexOf('fox') + 1,
    })
    paragraph().dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 })
    )
    // The dwell before the button appears (ADR-068).
    await new Promise(resolve => setTimeout(resolve, 500))
    const button = document.querySelector(
      '.enx-hover-sentence-translate-button'
    )
    expect(button).not.toBeNull()

    button!.shadowRoot!.querySelector('button')!.click()
    await settle()

    expect(sent.filter(m => m.type === 'openSentencePanel')).toEqual([])
    expectSentencePrompt()
  })
})

describe('sign-in while reading anonymously', () => {
  it('re-runs under the account when no accountChanged reaches the tab', async () => {
    // The first sync cannot be confirmed: no owner is ever recorded, so the
    // later sign-in is not an account change.
    createClient.mockImplementation(async () => ({
      ...signedOut,
      classifySession: async () => 'unconfirmed' as const,
    }))
    const { send } = await startReading()
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      async (_tabId: number, message: unknown) => send(message)
    )
    expect(tracker.__currentSessionForTests()).toBeNull()
    await send({
      action: 'setCurrentExplanationLanguage',
      explanationLanguage: 'zh-Hans',
    })

    createClient.mockImplementation(async () =>
      fakeSession('user-a', async () => 'token')
    )
    __resetClerkClientCacheForTests()
    await clickFox()
    showAllObserved()
    await settle()

    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(1, {
      action: 'accountChanged',
    })
    expect(overlays()).toHaveLength(0)
    expect(await send({ action: 'getPageInfo' })).toMatchObject({
      isEnxEnabled: true,
    })
    expect(sent.some(m => m.type === 'getReviewWords')).toBe(true)
    expect(tracker.__currentSessionForTests()).not.toBeNull()
    expect(await send({ action: 'getCurrentExplanationLanguage' })).toEqual({
      switchEnabled: true,
    })
  })

  it.each(['accountChanged', 'firstSignIn'])(
    '%s closes the popover and re-runs learning mode under the account',
    async action => {
      const { send } = await startReading()
      await clickFox()
      expect(overlays()).toHaveLength(1)
      expect(tracker.__currentSessionForTests()).toBeNull()

      localStorage['enx-ever-signed-in'] = true
      createClient.mockImplementation(async () =>
        fakeSession('user-a', async () => 'token')
      )
      __resetClerkClientCacheForTests()
      global.fetch = jest.fn(async (url: string) => {
        if (String(url).includes('/api/')) {
          return jsonResponse(200, { success: true, data: [], reviewWords: [] })
        }
        return jsonResponse(200, { success: true, data: [] })
      }) as unknown as typeof fetch

      await send({ action })
      showAllObserved()
      await settle()

      expect(overlays()).toHaveLength(0)
      expect(await send({ action: 'getPageInfo' })).toMatchObject({
        isEnxEnabled: true,
      })
      expect(tracker.__currentSessionForTests()).not.toBeNull()
      expect(sent.some(m => m.type === 'getReviewWords')).toBe(true)
    }
  )
})

describe('data-enx-looked-up on enx-ui', () => {
  it.each([
    ['/welcome', true],
    ['/reader/sample', true],
    ['/welcome', false],
  ])(
    'renders the appropriate invitation on %s (trusted: %s)',
    async (path, trusted) => {
      window.history.replaceState({}, '', path)
      document.body.innerHTML = `<article id="enx-reader-article"><p>${ARTICLE_TEXT}</p></article>`
      await jest.isolateModulesAsync(async () => {
        const { config } = await import('@/config/env')
        Object.assign(config, {
          rssxOrigins: [],
          uiOrigins: trusted ? [window.location.origin] : [],
        })
        await import('../content')
        tracker = await import('@/content/readingTracker')
      })
      const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock
        .calls
      const listener = calls[calls.length - 1][0] as Listener
      const send = (request: unknown) =>
        new Promise<Record<string, unknown>>(resolve => {
          listener(request, {}, resolve as Callback)
        })
      const reply = await send({ action: 'enxRun' })
      expect(reply).toMatchObject({
        success: true,
        completed: true,
        currentness: 'current',
      })
      showAllObserved()
      await settle()

      expect(document.documentElement.hasAttribute('data-enx-looked-up')).toBe(
        false
      )
      await clickFox()
      expect(document.documentElement.getAttribute('data-enx-looked-up')).toBe(
        trusted ? '1' : null
      )
      expect(inPopover('word-popover-content')).toHaveTextContent('noun 狐狸')
      if (trusted && path === '/welcome') {
        expect(inPopover('word-popover-anonymous')).toBeNull()
        const before = sent.length
        for (let click = 0; click < 2; click++) {
          ;(
            inPopover('word-popover-sentence-translation') as HTMLButtonElement
          ).click()
          await settle()
          expect(inPopover('word-popover-content')).toHaveTextContent(
            'noun 狐狸'
          )
          expect(inPopover('word-popover-anonymous')).toHaveTextContent(
            'Sign in to translate sentences and phrases.'
          )
        }
        expect(sent.slice(before)).toEqual([])
        ;(inPopover('word-popover-anonymous-sign-in') as HTMLButtonElement).click()
        expect(sent.slice(before)).toEqual([{ action: 'openWebSignIn' }])
      } else {
        expect(inPopover('word-popover-anonymous')).toHaveTextContent(
          SAVE_PROMPT
        )
      }
    }
  )

  it('does not stamp the mark on a non-enx-ui origin', async () => {
    // Restore the mock env's uiOrigins in case a prior test widened them.
    const { config } = await import('@/config/env')
    Object.assign(config, { uiOrigins: ['http://localhost:3000'] })
    await startReading()
    await clickFox()
    expect(document.documentElement.hasAttribute('data-enx-looked-up')).toBe(
      false
    )
  })
})
