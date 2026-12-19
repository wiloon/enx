// ADR-085: the word popover's sentence button sends the sentence to the side
// panel. Once the panel really opened the popover closes; otherwise it stays
// with the "click the toolbar icon" hint. The clicked word gets its own mark
// next to the active sentence highlight (ADR-025), with the same lifetime.
// These tests load the real content script against a jsdom page and a fake
// background.

import { showAllObserved } from '@/test/fakeIntersectionObserver'
import { WORD_HIGHLIGHT_KEY } from '@/config/preferences'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import {
  backgroundAnswer,
  clickWordIn as clickWord,
  installPageStubs,
  loadContentScript,
  settle,
  type Send,
  underlined,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

type Message = { type?: string; action?: string; word?: string }
type Callback = (response: unknown) => void

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'

const PAGE = `
  <article>
    <h1>Sense and Sensibility</h1>
    <p id="one">The family of Dashwood had long been settled in Sussex. Their estate
      was large, and their residence was at Norland Park, in the centre of their property.</p>
    <p id="two">${'The reader turns another page of the long story. '.repeat(16)}</p>
  </article>`

let sent: Message[]
let openSentencePanel: (callback: Callback) => void

const respond = (message: Message): unknown =>
  backgroundAnswer(message, {
    getReviewWords: () => ({ success: true, reviewWords: [['dashwood', 1]] }),
  })

let sendToContent: Send

const enable = async () => {
  sendToContent = await loadContentScript()
  expect(await sendToContent({ action: 'enxRun' })).toMatchObject({
    success: true,
  })
  await settle()
}

const popover = () =>
  document.querySelector('#enx-anchored-overlay')?.shadowRoot ?? null

const popoverWord = () =>
  popover()?.querySelector('[data-testid="word-popover-header"]')?.textContent

const hint = () =>
  popover()?.querySelector('[data-testid="word-popover-sentence-panel-hint"]')
    ?.textContent ?? null

const sendSentence = async () => {
  popover()!
    .querySelector<HTMLButtonElement>(
      '[data-testid="word-popover-sentence-translation"]'
    )!
    .click()
  await settle()
}

const highlighted = (name: string) =>
  [...(CSS.highlights.get(name) ?? [])].map(range =>
    (range as Range).toString().replace(/\s+/g, ' ')
  )
const sentenceMark = () => highlighted('enx-active-sentence')
const wordMark = () => highlighted('enx-clicked-word')

installPageStubs()

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  openSentencePanel = callback =>
    callback({ success: true, panelOpened: true })
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      if (!callback) return
      if (message.type === 'openSentencePanel') openSentencePanel(callback)
      else callback(respond(message))
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  document.head.innerHTML = ''
  document.body.innerHTML = PAGE
})

afterEach(() => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  jest.restoreAllMocks()
})

const HINT = /Click or right-click the Catglish toolbar icon/

describe('sending the sentence from the word popover', () => {
  it('closes the popover once the side panel opened', async () => {
    await enable()
    await clickWord('#one', 'Dashwood')
    expect(popoverWord()).toContain('Dashwood')

    await sendSentence()

    expect(sent.some(m => m.type === 'openSentencePanel')).toBe(true)
    expect(popover()).toBeNull()
  })

  it.each([
    [
      'the panel did not open',
      (callback: Callback) => callback({ success: true, panelOpened: false }),
    ],
    [
      'the request failed',
      (callback: Callback) => callback({ success: false, error: 'boom' }),
    ],
    [
      'sendMessage throws',
      () => {
        throw new Error('Could not establish connection')
      },
    ],
  ])('keeps the popover with the hint when %s', async (_case, reply) => {
    openSentencePanel = reply
    await enable()
    await clickWord('#one', 'Dashwood')

    await sendSentence()

    expect(popoverWord()).toContain('Dashwood')
    expect(hint()).toMatch(HINT)
  })

  it('a late reply for an earlier word leaves the next word’s popover open, without a hint', async () => {
    let replyForA: Callback | null = null
    openSentencePanel = callback => {
      replyForA = callback
    }
    await enable()
    await clickWord('#one', 'Dashwood')
    await sendSentence()
    expect(replyForA).not.toBeNull()

    await clickWord('#one', 'residence')
    expect(popoverWord()).toContain('residence')
    replyForA!({ success: true, panelOpened: true })
    await settle()

    expect(popoverWord()).toContain('residence')
    expect(hint()).toBeNull()
  })
})

describe('the clicked word mark (ADR-085)', () => {
  const SENTENCE =
    'The family of Dashwood had long been settled in Sussex.'

  it('restores the active marks on resize with underlines disabled', async () => {
    document.head.innerHTML =
      '<meta name="generator" content="tomeshelf 1.0.0">'
    const article = document.querySelector('article')!
    article.id = 'tomeshelf-content'
    article.setAttribute('data-tomeshelf-block', '1')
    Object.assign(article.style, {
      columnWidth: '240px',
      writingMode: 'horizontal-tb',
    })
    Object.defineProperty(article, 'computedStyleMap', {
      value: () => new Map([['block-size', '96px']]),
    })
    const originalResize = globalThis.ResizeObserver
    const observers = jest.fn(() => ({
      observe: jest.fn(),
      disconnect: jest.fn(),
      unobserve: jest.fn(),
    }))
    globalThis.ResizeObserver = observers
    const live = () =>
      observers.mock.results.filter(
        ({ value }) => !value.disconnect.mock.calls.length
      ).length
    const observeMutation = jest.spyOn(MutationObserver.prototype, 'observe')
    const flip = (enabled: boolean) => {
      for (const [listener] of (
        chrome.storage.onChanged.addListener as jest.Mock
      ).mock.calls) {
        listener({ [WORD_HIGHLIGHT_KEY]: { newValue: enabled } }, 'local')
      }
    }
    const queueResize = () => {
      let queued!: FrameRequestCallback
      const request = jest
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation(callback => {
          queued = callback
          return 1000
        })
      window.dispatchEvent(new Event('resize'))
      request.mockRestore()
      expect(queued).toBeDefined()
      return () => queued(0)
    }
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
      [WORD_HIGHLIGHT_KEY]: false,
    })
    try {
      await enable()
      await clickWord('#one', 'Dashwood')
      await sendSentence()
      expect(sentenceMark()).toEqual([SENTENCE])
      expect(live()).toBe(1)
      expect(
        observeMutation.mock.calls.some(
          ([target, options]) => target === article && options.characterData
        )
      ).toBe(false)
      const paragraph = document.querySelector('#one')!
      paragraph.replaceChildren(document.createTextNode(paragraph.textContent!))
      window.dispatchEvent(new Event('resize'))
      await settle()
      expect(sentenceMark()).toEqual([SENTENCE])
      expect(wordMark()).toEqual(['Dashwood'])
      const [word] = CSS.highlights.get('enx-clicked-word')!
      expect(word.startContainer).toBe(paragraph.firstChild)
      expect(word.startOffset).toBe(14)
      const messages = sent.slice()
      const obsoleteDisabled = queueResize()
      flip(true)
      expect(live()).toBe(1)
      expect(sentenceMark()).toEqual([SENTENCE])
      paragraph.replaceChildren(document.createTextNode(paragraph.textContent!))
      obsoleteDisabled()
      expect(sentenceMark()).toEqual([''])
      await settle()
      expect(sentenceMark()).toEqual([SENTENCE])
      const obsoleteEnabled = queueResize()
      flip(false)
      expect(live()).toBe(1)
      expect(wordMark()).toEqual(['Dashwood'])
      paragraph.replaceChildren(document.createTextNode(paragraph.textContent!))
      obsoleteEnabled()
      expect(sentenceMark()).toEqual([''])
      queueResize()()
      expect(sentenceMark()).toEqual([SENTENCE])
      expect(wordMark()).toEqual(['Dashwood'])
      expect(sent).toEqual(messages)
      const obsoleteMark = queueResize()
      document.body.click()
      expect(live()).toBe(0)
      obsoleteMark()
      expect(sentenceMark()).toEqual([])
      expect(wordMark()).toEqual([])
      await clickWord('#one', 'residence')
      await sendSentence()
      obsoleteMark()
      expect(wordMark()).toEqual(['residence'])
      expect(live()).toBe(1)
      const obsoleteSession = queueResize()
      await sendToContent({ action: 'enxStop' })
      obsoleteSession()
      expect(live()).toBe(0)
      expect(sentenceMark()).toEqual([])
      expect(wordMark()).toEqual([])
      await sendToContent({ action: 'enxRun' })
      await settle()
      await clickWord('#one', 'Dashwood')
      await sendSentence()
      obsoleteSession()
      expect(sentenceMark()).toEqual([SENTENCE])
      expect(wordMark()).toEqual(['Dashwood'])
      expect(live()).toBe(1)
    } finally {
      globalThis.ResizeObserver = originalResize
    }
  })

  it('marks only the clicked word next to the sentence highlight', async () => {
    await enable()
    await clickWord('#one', 'Dashwood')

    await sendSentence()

    expect(sentenceMark()).toEqual([SENTENCE])
    expect(wordMark()).toEqual(['Dashwood'])
  })

  it('dismisses the fallback popover while keeping both marks and review underlines', async () => {
    openSentencePanel = callback =>
      callback({ success: true, panelOpened: false })
    await enable()
    await clickWord('#one', 'Dashwood')
    await sendSentence()
    expect(popoverWord()).toContain('Dashwood')
    expect(sentenceMark()).toEqual([SENTENCE])
    expect(wordMark()).toEqual(['Dashwood'])
    showAllObserved()
    const review = underlined()
    expect(review).toContain('Dashwood')

    await sendToContent({ action: 'dismissPagePopover' })
    await settle()
    expect(popover()).toBeNull()
    expect(sentenceMark()).toEqual([SENTENCE])
    expect(wordMark()).toEqual(['Dashwood'])
    expect(underlined()).toEqual(review)

    await sendToContent({ action: 'dismissPagePopover' })
    document.body.click()
    expect(sentenceMark()).toEqual([])
    expect(wordMark()).toEqual([])
  })

  it('replaces both marks when another word’s sentence is sent', async () => {
    openSentencePanel = callback =>
      callback({ success: true, panelOpened: false })
    await enable()
    await clickWord('#one', 'Dashwood')
    await sendSentence()

    await clickWord('#one', 'residence')
    await sendSentence()

    expect(sentenceMark()).toHaveLength(1)
    expect(sentenceMark()[0]).toContain('residence')
    expect(wordMark()).toEqual(['residence'])
  })

  it.each([
    ['a click in the page', () => document.body.click()],
    [
      'a key press',
      () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
      },
    ],
    [
      'learning mode turning off',
      async () => {
        await sendToContent({ action: 'enxStop' })
      },
    ],
  ])('clears both marks on %s', async (_case, trigger) => {
    await enable()
    await clickWord('#one', 'Dashwood')
    await sendSentence()
    expect(sentenceMark()).toHaveLength(1)
    expect(wordMark()).toHaveLength(1)

    await trigger()

    expect(sentenceMark()).toEqual([])
    expect(wordMark()).toEqual([])
  })

  it('clears both marks when a fresh script takes over', async () => {
    await enable()
    await clickWord('#one', 'Dashwood')
    await sendSentence()
    expect(wordMark()).toHaveLength(1)

    ;(chrome.runtime as { id?: string }).id = undefined
    document.dispatchEvent(new Event(STAND_DOWN_EVENT))
    ;(chrome.runtime as { id?: string }).id = LIVE_ID

    expect(sentenceMark()).toEqual([])
    expect(wordMark()).toEqual([])
  })
})
