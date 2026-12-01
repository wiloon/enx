// The simpler synonym of an English in-context gloss (ADR-103 Decision 3): it
// comes back with the gloss, is stored with the card and shows as a plain row
// only for an English result.

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'

jest.mock('@/lib/sentry', () => ({ initSentry: jest.fn() }))
jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

import { sendMessageToBackground } from '@/services/api'
import { latestPageWordKey, pendingSentenceKey } from '@/lib/sidePanel'
import { emptyPanelHistory, panelHistoryKey } from '@/lib/panelHistoryStore'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import SidePanel from '../SidePanel'

const TAB = 7
const SENTENCE = 'He works for multinational companies that pay him.'
const ROW = 'sidepanel-context-synonym-multinational'

const send = sendMessageToBackground as jest.Mock

type Message = { type: string; word?: string }

const english = (senses = [['adj', 'Of many nations.']]) => ({
  English: 'multinational',
  Chinese: '',
  Pronunciation: '',
  ExplanationLanguage: 'en',
  Senses: senses.map(([pos, gloss]) => ({ pos, gloss })),
})

let context: (message: Message) => unknown
let combined: (message: Message) => unknown
let panelChrome: ReturnType<typeof installPanelHistoryChrome>

const hold = () => {
  let resolve!: (value: unknown) => void
  const promise = new Promise(r => (resolve = r))
  return { promise, reply: (value: unknown) => act(async () => resolve(value)) }
}

const sentTo = (type: string) =>
  send.mock.calls.map(([m]) => m as Message).filter(m => m.type === type)

const page = (key: string, value: Record<string, unknown>, eventId: string) =>
  act(async () => {
    panelChrome.fireStorageChange(
      { [key]: { newValue: { createdAt: 1, eventId, ...value } } },
      'session'
    )
  })

const lookUp = async () => {
  render(<SidePanel />)
  await page(
    pendingSentenceKey(TAB),
    { word: 'multinational', sentence: SENTENCE },
    'evt-1'
  )
  await screen.findByTestId('sidepanel-card-multinational')
}

const row = () => screen.queryByTestId(ROW)
// The stored word card, top level or nested in its sentence entry.
const stored = (): Record<string, unknown> => {
  const entries = (
    panelChrome.sessionBag[panelHistoryKey(TAB)] as {
      entries: (Record<string, unknown> & { words?: Record<string, unknown>[] })[]
    }
  ).entries
  const first = entries[0]
  return first.kind === 'sentence' ? first.words![0] : first
}

const seed = (extra: Record<string, unknown>) =>
  panelChrome.seedSession({
    [panelHistoryKey(TAB)]: {
      ...emptyPanelHistory(),
      entries: [
        {
          kind: 'word',
          word: 'multinational',
          key: 'multinational',
          explanationLanguage: 'en',
          senses: [{ pos: 'adj', gloss: 'Of many nations.' }],
          dictionaryStatus: 'loaded',
          contextSentence: SENTENCE,
          ...extra,
        },
      ],
    },
  })

const loaded = {
  contextStatus: 'loaded',
  contextChinese: 'in many countries',
  contextLanguage: 'en',
  contextSynonym: 'global',
}

beforeEach(() => {
  jest.clearAllMocks()
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  CSS.highlights.clear()
  panelChrome = installPanelHistoryChrome({ tabId: TAB })
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
  context = () => new Promise(() => {})
  combined = () => new Promise(() => {})
  send.mockImplementation(async (message: Message) => {
    switch (message.type) {
      case 'getExplanationLanguage':
        return { success: true, explanationLanguage: 'en' }
      case 'translateSentence':
        return { success: true, chinese: 'He works for global firms.' }
      case 'getOneWord':
        return { success: true, ecp: english() }
      case 'translateWordInContext':
        return context(message)
      case 'translateSentenceWithWords':
        return combined(message)
      default:
        return { success: false }
    }
  })
})

describe('an individual in-context answer', () => {
  it('shows an English synonym as a plain row below the gloss and why, above the dictionary block', async () => {
    context = () => ({
      success: true,
      chinese: 'in many countries',
      why: 'a compound',
      synonym: 'global',
      explanationLanguage: 'en',
    })
    await lookUp()

    const synonym = await screen.findByTestId(ROW)
    expect(synonym).toHaveTextContent('Simpler word: global')
    expect(synonym.querySelector('a, button')).toBeNull()
    const why = screen.getByTestId('sidepanel-context-why-multinational')
    const sense = screen.getByTestId('sidepanel-sense')
    expect(
      why.compareDocumentPosition(synonym) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      synonym.compareDocumentPosition(sense) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    await waitFor(() => expect(stored().contextSynonym).toBe('global'))
  })

  it('shows no row when the answer has no synonym', async () => {
    context = () => ({
      success: true,
      chinese: 'in many countries',
      why: '',
      explanationLanguage: 'en',
    })
    await lookUp()
    await waitFor(() =>
      expect(screen.getByTestId('sidepanel-card-multinational')).toHaveTextContent(
        'in many countries'
      )
    )
    expect(row()).toBeNull()
  })

  it('shows no row for a zh-Hans answer even with the field', async () => {
    context = () => ({
      success: true,
      chinese: '跨国的',
      why: '',
      synonym: 'global',
      explanationLanguage: 'zh-Hans',
    })
    await lookUp()
    await waitFor(() =>
      expect(screen.getByTestId('sidepanel-card-multinational')).toHaveTextContent(
        '跨国的'
      )
    )
    expect(row()).toBeNull()
  })

  it('leaves no row or stored synonym after a failure or a rejected message', async () => {
    seed({ ...loaded, contextStatus: 'error', contextError: 'x' })
    context = () => ({ success: false, error: 'AI unavailable' })
    render(<SidePanel />)
    fireEvent.click(
      await screen.findByTestId('sidepanel-retry-context-multinational')
    )
    await screen.findByTestId('sidepanel-context-error-multinational')
    expect(row()).toBeNull()
    expect(stored().contextSynonym).toBeUndefined()

    context = () => Promise.reject(new Error('port closed'))
    fireEvent.click(
      await screen.findByTestId('sidepanel-retry-context-multinational')
    )
    await waitFor(() => expect(sentTo('translateWordInContext')).toHaveLength(2))
    await screen.findByTestId('sidepanel-context-error-multinational')
    expect(row()).toBeNull()
    expect(stored().contextSynonym).toBeUndefined()
  })

  it('clears the old synonym while a retry loads and when the new answer omits it', async () => {
    seed({ ...loaded, contextStatus: 'error', contextError: 'x' })
    const reply = hold()
    context = () => reply.promise
    render(<SidePanel />)
    fireEvent.click(
      await screen.findByTestId('sidepanel-retry-context-multinational')
    )
    await waitFor(() => expect(sentTo('translateWordInContext')).toHaveLength(1))
    expect(stored().contextSynonym).toBeUndefined()
    expect(row()).toBeNull()

    await reply.reply({
      success: true,
      chinese: 'worldwide',
      why: '',
      explanationLanguage: 'en',
    })
    expect(row()).toBeNull()
    expect(stored().contextSynonym).toBeUndefined()
  })

  it('leaves no stored synonym on a card that times out', async () => {
    seed({
      ...loaded,
      contextStatus: 'loading',
      startedAt: 1,
      token: 5,
    })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-context-error-multinational')
    expect(row()).toBeNull()
    expect(stored().contextSynonym).toBeUndefined()
  })
})

describe('history', () => {
  it('shows the synonym of a restored English card and pre-field history without one', async () => {
    seed(loaded)
    render(<SidePanel />)
    expect(await screen.findByTestId(ROW)).toHaveTextContent(
      'Simpler word: global'
    )
  })

  it('renders history stored before the field without a row', async () => {
    seed({ ...loaded, contextSynonym: undefined })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-multinational')
    expect(row()).toBeNull()
  })

  it('does not show a stored synonym on a card whose response language is not English', async () => {
    seed({ ...loaded, contextLanguage: 'zh-Hans' })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-multinational')
    expect(row()).toBeNull()
  })

  it('keeps a loaded synonym when a page lookup refreshes the dictionary data, even if the sense list changed', async () => {
    seed(loaded)
    render(<SidePanel />)
    await screen.findByTestId(ROW)

    await page(
      latestPageWordKey(TAB),
      {
        word: 'multinational',
        ecp: english([
          ['adj', 'Of many nations.'],
          ['noun', 'A firm in many countries.'],
        ]),
      },
      'evt-refresh'
    )

    await waitFor(() =>
      expect(screen.getAllByTestId('sidepanel-sense')).toHaveLength(2)
    )
    expect(screen.getByTestId(ROW)).toHaveTextContent('Simpler word: global')
    expect(stored().contextSynonym).toBe('global')
  })
})

describe('the combined answer', () => {
  const absorb = async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')
    await page(
      latestPageWordKey(TAB),
      { word: 'multinational', ecp: english() },
      'evt-page'
    )
    await screen.findByTestId('sidepanel-card-multinational')
    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: SENTENCE },
      'evt-sentence'
    )
    await waitFor(() =>
      expect(sentTo('translateSentenceWithWords')).toHaveLength(1)
    )
  }

  it('shows the synonym with a usable gloss and sends no individual request', async () => {
    combined = () => ({
      success: true,
      chinese: 'He works for global firms.',
      explanationLanguage: 'en',
      words: [
        {
          word: 'multinational',
          chinese: 'in many countries',
          why: '',
          synonym: 'global',
        },
      ],
    })
    await absorb()

    expect(await screen.findByTestId(ROW)).toHaveTextContent(
      'Simpler word: global'
    )
    expect(sentTo('translateWordInContext')).toHaveLength(0)
    expect(stored()).toBeDefined()
  })

  it('shows no row for a gloss without a synonym, or for zh-Hans with one', async () => {
    combined = () => ({
      success: true,
      chinese: 'He works for global firms.',
      explanationLanguage: 'en',
      words: [{ word: 'multinational', chinese: 'in many countries', why: '' }],
    })
    await absorb()
    await waitFor(() =>
      expect(screen.getByTestId('sidepanel-card-multinational')).toHaveTextContent(
        'in many countries'
      )
    )
    expect(row()).toBeNull()
    expect(sentTo('translateWordInContext')).toHaveLength(0)
  })

  it('shows no row for a zh-Hans combined gloss that carries a synonym', async () => {
    combined = () => ({
      success: true,
      chinese: '他为跨国公司工作。',
      explanationLanguage: 'zh-Hans',
      words: [
        { word: 'multinational', chinese: '跨国的', why: '', synonym: 'global' },
      ],
    })
    await absorb()
    await waitFor(() =>
      expect(screen.getByTestId('sidepanel-card-multinational')).toHaveTextContent(
        '跨国的'
      )
    )
    expect(row()).toBeNull()
  })

  it('shows the synonym of the individual fallback for a missing combined gloss', async () => {
    combined = () => ({
      success: true,
      chinese: 'He works for global firms.',
      explanationLanguage: 'en',
      words: [{ word: 'multinational', chinese: '', why: '' }],
    })
    context = () => ({
      success: true,
      chinese: 'in many countries',
      why: '',
      synonym: 'global',
      explanationLanguage: 'en',
    })
    await absorb()

    expect(await screen.findByTestId(ROW)).toHaveTextContent(
      'Simpler word: global'
    )
    expect(sentTo('translateWordInContext')).toHaveLength(1)
  })

  it('leaves no row after a combined failure', async () => {
    combined = () => ({ success: false, error: 'AI unavailable' })
    await absorb()
    await screen.findByTestId('sidepanel-error')
    expect(row()).toBeNull()
    expect(stored().contextSynonym).toBeUndefined()
  })
})
