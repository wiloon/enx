// Page-driving helpers shared by the content-script suites: clicking a word
// in jsdom, reading the CSS highlights, and the geometry/popover stubs a
// jsdom page lacks.

import { deferred } from '@/test/deferred'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import type { SiteOrigins } from '@/lib/siteAdapters'

export const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
export const signedInRecordingAccess = {
  access: 'signed-in',
  subject: 'user-a',
  positionSession: 'confirmed-session',
} as const

export type Send = (request: unknown) => Promise<Record<string, unknown>>
export type ContentMessageListener = (
  request: unknown,
  sender: unknown,
  sendResponse: (r: unknown) => void
) => unknown

// Loads the real content script in an isolated module registry (the suite
// must jest.mock('@/config/env')) and returns both its promise-based sender
// and raw chrome.runtime.onMessage listener callback. `prepare` runs in that
// registry before the script loads, so a suite can replace a module the
// script constructs at import.
export const loadContentScriptListener = async (
  origins: Partial<SiteOrigins> = {},
  inside?: () => Promise<void>,
  prepare?: () => Promise<void>
): Promise<{ send: Send; listener: ContentMessageListener }> => {
  await jest.isolateModulesAsync(async () => {
    await prepare?.()
    const { config } = await import('@/config/env')
    Object.assign(config, { rssxOrigins: [], ...origins })
    await import('../content/content')
    await inside?.()
  })
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  const listener = calls[calls.length - 1][0] as ContentMessageListener
  const send: Send = request =>
    new Promise(resolve => {
      listener(request, {}, resolve as (r: unknown) => void)
    })
  return { send, listener }
}

// Loads the real content script in an isolated module registry (the suite
// must jest.mock('@/config/env')) and returns a sender for its message
// listener. `inside` runs in the same isolated registry, for a suite that needs
// a module instance the script shares.
export const loadContentScript = async (
  origins: Partial<SiteOrigins> = {},
  inside?: () => Promise<void>
): Promise<Send> => (await loadContentScriptListener(origins, inside)).send

// Delay the saved article choice so callers can exercise initial preparation.
export const holdArticleChoiceRead = () => {
  const held = deferred<Record<string, unknown>>()
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    (key: string) =>
      key.startsWith('articleChoice:') ? held.promise : Promise.resolve({})
  )
  return held
}

// The background's answer to a getOneWord lookup of `word`.
export const lookupAnswer = (word?: string) => ({
  success: true,
  ecp: {
    Key: word,
    English: word,
    Chinese: '词',
    Pronunciation: '',
    LoadCount: 1,
    Known: false,
    WordType: 0,
  },
})

export const languagePreferences = (language: 'en' | 'zh-Hans', enabled = false) => ({
  aiWordFallback: { value: null, effective: true, editable: true },
  aiWordFallbackNoticeAck: { value: null, effective: false, editable: true },
  explanationLanguage: { value: language, effective: language, editable: true },
  explanationLanguageSwitch: { value: enabled, effective: enabled, editable: true },
})

// A fake background that answers the messages every page needs; `overrides`
// replaces the answer for a message type.
export const backgroundAnswer = (
  message: { type?: string; word?: string },
  overrides: Record<string, () => unknown> = {}
): unknown => {
  const override = message.type && overrides[message.type]
  if (override) return override()
  switch (message.type) {
    case 'getReviewWords':
      return { success: true, reviewWords: [] }
    case 'getOneWord':
      return lookupAnswer(message.word)
    case 'shouldAutoEnable':
      return { success: true, autoEnable: false }
    case 'openReadingPosition':
      return { ok: true, position: null }
    default:
      return { success: true }
  }
}

export class FakeNavigation {
  listeners: ((event: NavigateEvent) => void)[] = []
  addEventListener(_type: 'navigate', l: (event: NavigateEvent) => void) {
    this.listeners.push(l)
  }
  removeEventListener(_type: 'navigate', l: (event: NavigateEvent) => void) {
    this.listeners = this.listeners.filter(x => x !== l)
  }
  navigate(url: string, hashChange = false) {
    const event = {
      destination: { url },
      navigationType: 'push',
      hashChange,
      downloadRequest: null,
    } as unknown as NavigateEvent
    this.listeners.forEach(l => l(event))
  }
}

// The jsdom page is http://localhost/; as an RSSX origin it is an SPA site.
export const SPA_ORIGINS = { rssxOrigins: ['http://localhost'] }

export const loadSpaScript = async () => {
  const navigation = new FakeNavigation()
  ;(window as { navigation?: unknown }).navigation = navigation
  const send = await loadContentScript(SPA_ORIGINS)
  return { send, navigation }
}

// Every script loaded so far stands down, so none leaks into the next test.
export const standDownContentScripts = () => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
}

export const resetReadingPositionPage = () => {
  delete process.env.VITE_PINNED_SENTENCES_ENABLED
  delete process.env.VITE_READING_POSITIONS_ENABLED
  standDownContentScripts()
  CSS.highlights.clear()
  jest.restoreAllMocks()
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
export const settle = async () => {
  for (let i = 0; i < 20; i++) await flush()
}
export const spaSettle = async () => {
  await new Promise(resolve => setTimeout(resolve, 150)) // ready debounce
  await settle()
}

export const underlined = () =>
  [...CSS.highlights]
    .filter(([name]) => name.startsWith('enx-hl-'))
    .flatMap(([, h]) =>
      [...(h as unknown as Iterable<Range>)].map(r => r.toString())
    )

// jsdom has no layout: resolve the caret lookup to `word` inside `text`, then
// click `target`.
const clickInText = async (
  text: Node,
  target: Element,
  word: string,
  wait: () => Promise<unknown>
) => {
  const offset = text.textContent!.indexOf(word) + 1
  ;(
    document as unknown as {
      caretPositionFromPoint: (x: number, y: number) => unknown
    }
  ).caretPositionFromPoint = () => ({ offsetNode: text, offset })
  const uncancelled = target.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 5,
      clientY: 5,
    })
  )
  await wait()
  return uncancelled
}

export const clickWord = (paragraph: Element, word: string) =>
  clickInText(paragraph.firstChild!, paragraph, word, settle)

// The first text node under `selector` holding `word`.
export const textHolding = (selector: string, word: string): Text => {
  const walker = document.createTreeWalker(
    document.querySelector(selector)!,
    NodeFilter.SHOW_TEXT
  )
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).data.includes(word)) return node as Text
  }
  throw new Error(`no text "${word}" under ${selector}`)
}

// Clicks `word` inside the first text node under `selector`.
export const clickWordIn = (
  selector: string,
  word: string,
  wait: () => Promise<unknown> = settle
) => {
  const text = textHolding(selector, word)
  return clickInText(text, text.parentElement!, word, wait)
}

export const PAGE_BOX = new DOMRect(0, 0, 1000, 1000)

// Call at module level of a suite: stubs the popover API and, before all
// tests, the range geometry.
export const installPageStubs = () => {
  const popoverProto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void
    hidePopover?: () => void
  }
  for (const method of ['showPopover', 'hidePopover'] as const) {
    popoverProto[method] ??= () => {}
  }
  beforeAll(() => {
    Range.prototype.getClientRects = () => [PAGE_BOX] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => PAGE_BOX
  })
}

export const silenceConsole = () => {
  for (const m of ['log', 'debug', 'warn', 'error'] as const)
    jest.spyOn(console, m).mockImplementation(() => {})
}

// Stub the layout inputs only. Resize events still run the production
// Tomeshelf watcher and its scheduled refresh in the content script.
export function paginatedArticle() {
  document.head.innerHTML = '<meta name="generator" content="tomeshelf 1.0.0">'
  const article = document.querySelector('article')!
  article.id = 'tomeshelf-content'
  Object.assign(article.style, {
    overflowX: 'hidden',
    columnWidth: '240px',
    writingMode: 'horizontal-tb',
  })
  Object.defineProperty(article, 'computedStyleMap', {
    value: () => new Map([['block-size', '96px']]),
  })
  const original = globalThis.ResizeObserver
  globalThis.ResizeObserver = jest.fn(() => ({
    observe: jest.fn(),
    disconnect: jest.fn(),
    unobserve: jest.fn(),
  }))
  return () => {
    globalThis.ResizeObserver = original
  }
}
