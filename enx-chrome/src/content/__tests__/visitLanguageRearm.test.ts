// ADR-129 / #1754: the popover's 中 / EN choice lives in content-script memory
// for the page visit. It survives runLearningMode's re-arm, so the next click
// still asks for the language chosen. The real content script runs against a
// jsdom page and its lookups go through the real background handlers.

import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')
jest.mock('@/lib/auth/selectWorkerAuth', () =>
  jest.requireActual('@/test/fakeWorkerAuth')
)

import { createClient, fakeSession } from '@/test/fakeWorkerAuth'
import { __resetClerkClientCacheForTests } from '@/background/background'

type Message = {
  type?: string
  action?: string
  explanationLanguage?: string
}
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

let sent: Message[]
let sessionStorage: Record<string, unknown>

const foxIn = (language: string) => [
  {
    Word: 'fox',
    Status: 'found',
    Id: 'w-fox',
    Key: 'fox',
    English: 'fox',
    Chinese: language === 'en' ? '' : '狐狸',
    ...(language === 'en'
      ? { Senses: [{ pos: 'noun', gloss: 'a small wild dog' }] }
      : {}),
    Pronunciation: '',
    LoadCount: 1,
    Known: false,
    WordType: 0,
    ExplanationLanguage: language,
  },
]

// The answer follows the request-level language, like enx-api.
const entriesAnswer = (init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as {
    explanationLanguage?: string
  }
  return foxIn(body.explanationLanguage ?? 'zh-Hans')
}

const jsonResponse = (body: unknown) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
})

const BACKGROUND_TYPES = new Set(['getOneWord', 'recordWordLookup'])
const canned = (message: Message): unknown => {
  switch (message.type) {
    case 'getReviewWords':
      return { success: true, reviewWords: [['fox', 1]] }
    case 'shouldAutoEnable':
      return { success: true, autoEnable: false }
    default:
      return { success: true }
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const settle = async () => {
  for (let i = 0; i < 20; i++) await flush()
}

const loadContentScript = async () => {
  await jest.isolateModulesAsync(async () => {
    const { config } = await import('@/config/env')
    Object.assign(config, { rssxOrigins: [] })
    await import('../content')
  })
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  const listener = calls[calls.length - 1][0] as Listener
  return (request: unknown) =>
    new Promise<Record<string, unknown>>(resolve => {
      listener(request, {}, resolve as Callback)
    })
}

const paragraph = () => document.querySelector('article p')!
const overlays = () => document.querySelectorAll('#enx-anchored-overlay')
const popoverRoot = () => overlays()[0]?.shadowRoot
const lookups = () => sent.filter(m => m.type === 'getOneWord')
const preferenceWrites = () =>
  (global.fetch as jest.Mock).mock.calls.filter(
    ([url, init]) =>
      String(url).includes('/api/me/preferences') && init?.method === 'PUT'
  )

const clickFox = async () => {
  const text = paragraph().firstChild!
  const offset = text.textContent!.indexOf('fox') + 1
  ;(
    document as unknown as {
      caretPositionFromPoint: (x: number, y: number) => unknown
    }
  ).caretPositionFromPoint = () => ({ offsetNode: text, offset })
  paragraph().dispatchEvent(
    new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 })
  )
  await settle()
}

const chooseEnglish = async () => {
  popoverRoot()!
    .querySelector<HTMLButtonElement>('[role="group"] button[aria-label="English"]')!
    .click()
  await settle()
}

const popoverProto = HTMLElement.prototype as HTMLElement & {
  showPopover?: () => void
  hidePopover?: () => void
}
popoverProto.showPopover ??= () => {}
popoverProto.hidePopover ??= () => {}

const BOX = {
  left: 0,
  top: 0,
  right: 1000,
  bottom: 1000,
  width: 1000,
  height: 1000,
  x: 0,
  y: 0,
}

beforeAll(() => {
  Range.prototype.getClientRects = () => [BOX] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => BOX as DOMRect
})

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  __resetClerkClientCacheForTests()
  sent = []
  sessionStorage = {}
  createClient.mockImplementation(async () =>
    fakeSession('user-a', jest.fn(async () => 'token'))
  )
  global.fetch = jest.fn(async (url: string, init?: RequestInit) =>
    jsonResponse(
      url.includes('/api/dictionary/entries') ? entriesAnswer(init) : {}
    )
  ) as unknown as typeof fetch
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
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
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
  document.head.innerHTML = ''
  document.body.innerHTML = `<article><p>${ARTICLE_TEXT}</p></article>`
})

afterEach(() => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  jest.restoreAllMocks()
})

describe('the visit language across a re-arm', () => {
  it('keeps asking for the chosen language after learning mode is re-armed', async () => {
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    showAllObserved()
    await settle()
    await clickFox()
    await chooseEnglish()
    expect(lookups().at(-1)).toMatchObject({ explanationLanguage: 'en' })

    // enxRun on an enabled page tears down and re-runs (ADR-010 Decision 7).
    await send({ action: 'enxRun' })
    showAllObserved()
    await settle()
    const before = lookups().length
    await clickFox()

    expect(lookups().slice(before)).toEqual([
      { type: 'getOneWord', word: 'fox', explanationLanguage: 'en' },
    ])
    expect(popoverRoot()!.textContent).toContain('a small wild dog')
    expect(preferenceWrites()).toEqual([])
  })
})
