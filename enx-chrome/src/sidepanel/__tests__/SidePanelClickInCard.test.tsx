// ADR-103: any English word shown in the panel can be clicked to look it up.
// Driven as the browser drives it: a DOM selection and a mouseup on a rendered
// surface, observed through the messages sent to the background.

// jscpd:ignore-start (each test file mocks the config it needs; a jest.mock factory cannot be shared)
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
// The account preference stays zh-Hans throughout: AI text eligibility must
// come from the language stored with each result, not from the preference.
jest.mock('@/lib/assumedLanguageQuery', () => ({
  assumedLanguage: async () => 'zh-Hans',
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

import { sendMessageToBackground } from '@/services/api'
import { sentenceCardId, type PanelEntry } from '@/lib/panelHistory'
import {
  emptyPanelHistory,
  panelHistoryKey,
  // jscpd:ignore-end (the shared test header ends here)
} from '@/lib/panelHistoryStore'
import { pendingSentenceKey } from '@/lib/sidePanel'
import SidePanel from '../SidePanel'


const TAB = 7
const SENTENCE = 'Cats are great pets.'
const SENTENCE_ID = sentenceCardId(SENTENCE)

const mockSend = sendMessageToBackground as jest.Mock

type Message = { type: string; word?: string; sentence?: string; explanationLanguage?: string; refresh?: boolean; wordId?: string }
const sent = (type: string): Message[] =>
  mockSend.mock.calls
    .map(call => call[0] as Message)
    .filter(message => message.type === type)

// Replies by message type; a lookup of any word resolves with one definition.
const replies: Record<string, unknown> = {}
const reply = async (message: Message) =>
  replies[message.type] ??
  (message.type === 'getOneWord'
    ? {
        success: true,
        ecp: { Id: `id-${message.word}`, Chinese: 'n. 词', LoadCount: 1 },
      }
    : message.type === 'recordWordLookup'
      ? { success: true, queryCount: 2 }
      : { success: true, chinese: '语境义' })

let sessionBag: Record<string, unknown>

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(replies)) delete replies[key]
  mockSend.mockImplementation(reply)
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  window.getSelection()?.removeAllRanges()
  sessionBag = {}
  type Listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => void
  const listeners: Listener[] = []
  ;(chrome.storage.session.get as jest.Mock).mockImplementation(
    async (keys: string | string[]) =>
      Object.fromEntries(
        [keys]
          .flat()
          .filter(key => key in sessionBag)
          .map(key => [key, sessionBag[key]])
      )
  )
  ;(chrome.storage.session.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => {
      Object.assign(sessionBag, items)
      const changes = Object.fromEntries(
        Object.entries(items).map(([key, newValue]) => [key, { newValue }])
      )
      listeners.forEach(listener => listener(changes, 'session'))
    }
  )
  ;(chrome.storage.session.remove as jest.Mock).mockImplementation(
    async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete sessionBag[key]
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(async (_tab, message) =>
    message.action === 'refreshExplanationLanguagePreferences'
      ? { ok: true, data: { explanationLanguage: { effective: 'zh-Hans', editable: true } } }
      : undefined
  )
  ;(chrome.tabs.get as jest.Mock).mockResolvedValue({ id: TAB })
  ;(chrome.storage.onChanged.addListener as jest.Mock).mockImplementation(
    (listener: Listener) => listeners.push(listener)
  )
  ;(chrome.storage.onChanged.removeListener as jest.Mock).mockImplementation(
    () => {}
  )
  let queue: Promise<unknown> = Promise.resolve()
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, a: unknown, b?: unknown) => {
        const callback = (typeof a === 'function' ? a : b) as () => unknown
        const result = queue.then(callback)
        queue = result.catch(() => {})
        return result
      },
    },
  })
})

type Card = Extract<PanelEntry, { kind: 'word' }>

const wordCard = (word: string, extra: Partial<Card> = {}): Card => ({
  kind: 'word',
  word,
  key: word.toLowerCase(),
  dictionaryStatus: 'loaded',
  contextStatus: 'none',
  ...extra,
})

const sentenceEntry = (
  extra: Partial<Extract<PanelEntry, { kind: 'sentence' }>> = {}
): PanelEntry => ({
  kind: 'sentence',
  id: SENTENCE_ID,
  sentence: SENTENCE,
  clickedWord: '',
  status: 'loaded',
  chinese: 'Felines make wonderful companions.',
  errorMessage: '',
  words: [],
  ...extra,
})

const show = async (...entries: PanelEntry[]) => {
  sessionBag[panelHistoryKey(TAB)] = { ...emptyPanelHistory(), entries }
  const view = render(<SidePanel />)
  await screen.findByText(`History · ${entries.length}`)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Simplified Chinese' })).toHaveAttribute('aria-pressed', 'true'))
  return view
}

// A mouseup with `token` selected in the element showing `text`.
const clickWord = (text: string | RegExp, token: string) => {
  const el = screen.getByText(text, { normalizer: s => s })
  const node = Array.from(el.childNodes).find(
    node =>
      node.nodeType === Node.TEXT_NODE && node.textContent?.includes(token)
  ) as Text
  const start = node.data.indexOf(token)
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + token.length)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.mouseUp(el)
}

const settle = () =>
  act(() => new Promise<void>(resolve => setTimeout(resolve, 20)))

const expectLookup = async (word: string, context: string) => {
  await waitFor(() =>
    expect(sent('translateWordInContext')).toContainEqual(
      expect.objectContaining({ word, sentence: context })
    )
  )
  expect(sent('getOneWord')).toContainEqual(expect.objectContaining({ word }))
}

const cardOrder = () =>
  screen
    .getAllByTestId(/^sidepanel-card-/)
    .map(el => el.dataset.testid!.replace('sidepanel-card-', ''))

const ENGLISH_CARD = wordCard('multinational', {
  explanationLanguage: 'en',
  contextStatus: 'loaded',
  contextChinese: 'a firm operating across borders',
  contextLanguage: 'en',
  contextWhy: 'Narrower than usual here.',
  lemmaNote: 'plural of multinational',
  pronunciationUS: '/mʌlti/',
  senses: [
    {
      pos: 'noun',
      gloss: 'a company owning a subsidiary abroad',
      example: 'the multinational expanded rapidly',
    },
  ],
})

describe('SidePanel click in the panel (ADR-103)', () => {
  it('recovers a stale counted lookup ID in the captured language', async () => {
    await show(sentenceEntry({ chineseLanguage: 'en' }))
    fireEvent.click(screen.getByRole('button', { name: 'English' }))
    mockSend.mockImplementation(async (message: Message) => {
      if (message.type === 'getOneWord') return { success: true, ecp: {
        Id: message.refresh ? 'fresh' : 'stale', ExplanationLanguage: 'en',
        Senses: [{ gloss: message.refresh ? 'recovered definition' : 'old definition' }],
      } }
      if (message.type === 'recordWordLookup') return message.wordId === 'stale'
        ? { success: false, status: 404 } : { success: true, queryCount: 2 }
      return reply(message)
    })
    clickWord('Felines make wonderful companions.', 'wonderful')
    fireEvent.click(screen.getByRole('button', { name: 'Simplified Chinese' }))
    await screen.findByText('recovered definition')
    expect(sent('getOneWord')).toEqual([
      { type: 'getOneWord', word: 'wonderful', explanationLanguage: 'en' },
      { type: 'getOneWord', word: 'wonderful', refresh: true, explanationLanguage: 'en' },
    ])
    expect(sent('recordWordLookup').map(m => m.wordId)).toEqual(['stale', 'fresh'])
    expect(sent('translateWordInContext')).toEqual([expect.objectContaining({ explanationLanguage: 'en' })])
  })

  it('looks up a word of the English restatement with the restatement as context', async () => {
    await show(sentenceEntry({ chineseLanguage: 'en' }))

    clickWord('Felines make wonderful companions.', 'wonderful')

    await expectLookup('wonderful', 'Felines make wonderful companions.')
    expect(cardOrder()).toEqual(['wonderful'])
  })

  it.each([
    [
      'the English in-context gloss',
      'a firm operating across borders',
      'borders',
    ],
    ['a sense gloss', 'a company owning a subsidiary abroad', 'subsidiary'],
    ['a sense example', 'the multinational expanded rapidly', 'rapidly'],
  ])(
    'looks up a word of %s and puts it below the card',
    async (_surface, text, word) => {
      await show(ENGLISH_CARD, wordCard('zebra'))

      clickWord(text, word)

      await expectLookup(word, text)
      expect(cardOrder()).toEqual(['multinational', word, 'zebra'])
      await waitFor(() =>
        expect(sent('recordWordLookup')).toEqual([
          expect.objectContaining({ wordId: `id-${word}` }),
        ])
      )
    }
  )

  it('looks up an English word of a Chinese definition with its line as context', async () => {
    const definition = 'n. 公司\nn. 拥有 noun 的 2020 集团'
    await show(wordCard('multinational', { dictionaryChinese: definition }))

    // Each line of the definition is a sense of its own (ADR-103 Decision 2).
    const line = ' 拥有 noun 的 2020 集团'
    clickWord(' 公司', '公司')
    clickWord(line, '2020')
    for (const badge of screen.getAllByTestId('definition-pos')) {
      const range = document.createRange()
      range.selectNodeContents(badge)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
      fireEvent.mouseUp(badge)
    }
    await settle()
    expect(mockSend).not.toHaveBeenCalled()

    clickWord(line, 'noun')
    await expectLookup('noun', 'n. 拥有 noun 的 2020 集团')
  })

  it('looks up a word inside a sentence card, below the clicked card', async () => {
    await show(sentenceEntry({ words: [ENGLISH_CARD, wordCard('zebra')] }))

    clickWord('a company owning a subsidiary abroad', 'company')

    await expectLookup('company', 'a company owning a subsidiary abroad')
    expect(cardOrder()).toEqual(['multinational', 'company', 'zebra'])
  })

  it('ignores several selected words and the surfaces left out', async () => {
    await show(sentenceEntry({ chineseLanguage: 'en', words: [ENGLISH_CARD] }))

    clickWord('Felines make wonderful companions.', 'wonderful companions')
    clickWord('a company owning a subsidiary abroad', 'company owning')
    clickWord('Narrower than usual here.', 'usual')
    clickWord('plural of multinational', 'plural')
    clickWord('US /mʌlti/', 'US')
    clickWord('noun', 'noun')
    clickWord('in context', 'context')
    clickWord('multinational', 'multinational')
    await settle()

    expect(mockSend).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sidepanel-phrase-confirm')).toBeNull()
  })

  it('leaves AI text whose language was never recorded inert', async () => {
    await show(
      sentenceEntry({
        words: [{ ...ENGLISH_CARD, contextLanguage: undefined }],
      })
    )

    clickWord('Felines make wonderful companions.', 'wonderful')
    clickWord('a firm operating across borders', 'borders')
    await settle()

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('flashes a matching card above the clicked one and changes nothing else', async () => {
    // The click's identity is in the selected language.
    await show(
      wordCard('subsidiary', { explanationLanguage: 'en' }),
      ENGLISH_CARD
    )
    fireEvent.click(screen.getByRole('button', { name: 'English' }))

    clickWord('a company owning a subsidiary abroad', 'subsidiary')

    await waitFor(() =>
      expect(screen.getByTestId('sidepanel-card-subsidiary')).toHaveAttribute(
        'data-flash',
        'true'
      )
    )
    expect(cardOrder()).toEqual(['subsidiary', 'multinational'])
    expect(mockSend).not.toHaveBeenCalled()
    await waitFor(
      () =>
        expect(
          screen.getByTestId('sidepanel-card-subsidiary')
        ).not.toHaveAttribute('data-flash'),
      { timeout: 2000 }
    )
  })

  // The language each AI answer was written in is stored with its text.
  const pageSends = (words: Card[] = []) => {
    if (words.length > 0)
      sessionBag[panelHistoryKey(TAB)] = {
        ...emptyPanelHistory(),
        entries: words,
      }
    sessionBag[pendingSentenceKey(TAB)] = {
      sentence: SENTENCE,
      word: '',
      createdAt: 1,
      eventId: 'e1',
    }
    render(<SidePanel />)
  }

  it('makes a new English restatement clickable', async () => {
    replies.translateSentence = {
      success: true,
      chinese: 'Felines make wonderful companions.',
      explanationLanguage: 'en',
    }
    pageSends()
    await screen.findByText('Felines make wonderful companions.')

    clickWord('Felines make wonderful companions.', 'wonderful')

    await expectLookup('wonderful', 'Felines make wonderful companions.')
  })

  it('makes the restatement and glosses of a combined answer clickable', async () => {
    replies.translateSentenceWithWords = {
      success: true,
      chinese: 'Felines make wonderful companions.',
      words: [{ word: 'great', chinese: 'very good indeed', why: '' }],
      explanationLanguage: 'en',
    }
    pageSends([wordCard('great', { dictionaryChinese: 'adj. 好' })])
    await screen.findByText('very good indeed')

    clickWord('very good indeed', 'indeed')
    await expectLookup('indeed', 'very good indeed')
    clickWord('Felines make wonderful companions.', 'wonderful')
    await expectLookup('wonderful', 'Felines make wonderful companions.')
  })

  it('makes a gloss fetched for one word clickable', async () => {
    replies.translateWordInContext = {
      success: true,
      chinese: 'a young feline',
      explanationLanguage: 'en',
    }
    await show(ENGLISH_CARD)
    clickWord('a company owning a subsidiary abroad', 'company')
    await screen.findByText('a young feline')

    clickWord('a young feline', 'young')

    await expectLookup('young', 'a young feline')
  })
})
