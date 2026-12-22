// The sense the model picked for the sentence is marked on the word card
// (ADR-103 Decision 2): the list goes out with the AI request, and a valid
// pick comes back as a marker in the same render as the gloss.

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  // jscpd:ignore-start (each test file mocks the config it needs; a jest.mock factory cannot be shared)
  within,
} from '@testing-library/react'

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
const SENTENCE = 'Better late than never.'
// jscpd:ignore-end (the shared test header ends here)

const send = sendMessageToBackground as jest.Mock

type Message = {
  type: string
  word?: string
  dictionarySenses?: string[]
  lemmaNote?: string
  sentenceWords?: { word: string; dictionarySenses?: string[] }[]
}

const SENSES: [pos: string, gloss: string][] = [
  ['conj', 'in comparison.'],
  ['conj', 'rather.'],
  ['prep', 'compared to.'],
  ['adv', 'then.'],
  ['name', 'A surname.'],
]
const LIST = [
  'conj: in comparison.',
  'conj: rather.',
  'prep: compared to.',
  'adv: then.',
]

const english = (senses = SENSES) => ({
  English: 'than',
  Chinese: '',
  Pronunciation: '',
  ExplanationLanguage: 'en',
  LemmaNote: 'form of than',
  Senses: senses.map(([pos, gloss]) => ({ pos, gloss })),
})

const CHINESE =
  'conj. 比; 除…外；与其\nconj. 就\n\nprep. 比；超过\nadv. 当时\nn. [人名] 坦'

let assumed: 'zh-Hans' | 'en'
let dictionary: () => unknown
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

const lookUpThan = async (eventId = 'evt-than') => {
  render(<SidePanel />)
  await page(
    pendingSentenceKey(TAB),
    { word: 'than', sentence: SENTENCE },
    eventId
  )
  await screen.findByTestId('sidepanel-card-than')
}

const card = () => screen.getByTestId('sidepanel-card-than')
const listed = () =>
  within(card())
    .queryAllByTestId('sidepanel-sense')
    .map(li => li.textContent?.trim())
const marked = () =>
  within(card())
    .queryAllByTestId('sidepanel-sense')
    .filter(
      li => li.getAttribute('aria-description') === 'Matches this context'
    )
    .map(li => li.textContent?.trim())
const toggle = () => screen.getByTestId('sidepanel-toggle-meaning-than')

beforeEach(() => {
  jest.clearAllMocks()
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  CSS.highlights.clear()
  panelChrome = installPanelHistoryChrome({ tabId: TAB })
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
  assumed = 'en'
  dictionary = () => ({ success: true, ecp: english() })
  context = () => new Promise(() => {})
  combined = () => new Promise(() => {})
  send.mockImplementation(async (message: Message) => {
    switch (message.type) {
      case 'getExplanationLanguage':
        return { success: true, explanationLanguage: assumed }
      case 'translateSentence':
        return { success: true, chinese: '宁迟勿无。' }
      case 'getOneWord':
        return dictionary()
      case 'translateWordInContext':
        return context(message)
      case 'translateSentenceWithWords':
        return combined(message)
      default:
        return { success: false }
    }
  })
})

describe('the in-context sense mark', () => {
  it.each(['en', 'zh-Hans'] as const)(
    'keeps a single eligible %s sense quiet',
    async language => {
      assumed = language
      dictionary = () => ({
        success: true,
        ecp:
          language === 'en'
            ? english([SENSES[0], SENSES[4]])
            : {
                English: 'than',
                Chinese: 'conj. 比; 除…外\nn. [人名] 坦',
                ExplanationLanguage: language,
              },
      })
      context = () => ({
        success: true,
        chinese: 'Context gloss',
        why: 'Context reason',
        sense: 1,
      })
      await lookUpThan()
      await waitFor(() => expect(card()).toHaveTextContent('Context gloss'))
      expect(card()).toHaveTextContent('Context reason')
      const sense = within(card()).getByTestId('sidepanel-sense')
      expect(sense).toHaveTextContent(
        language === 'en' ? 'in comparison.' : 'conj 比; 除…外'
      )
      expect(sense).not.toHaveClass('border-l-2')
      expect(within(sense).getByText('conj', { exact: true })).toHaveClass(
        'bg-muted'
      )
      expect(sense).not.toHaveAccessibleDescription()
      expect(card()).not.toHaveTextContent('this fits')
    }
  )

  it('sends the filtered list with the lemma note outside it, and marks a shown pick without reordering', async () => {
    const reply = hold()
    context = () => reply.promise
    await lookUpThan()
    await waitFor(() =>
      expect(sentTo('translateWordInContext')).toHaveLength(1)
    )

    expect(sentTo('translateWordInContext')[0]).toMatchObject({
      dictionarySenses: LIST,
      lemmaNote: 'form of than',
    })
    expect(listed()).toEqual(['conj in comparison.', 'prep compared to.'])
    expect(marked()).toEqual([])

    await reply.reply({ success: true, chinese: '比', why: '', sense: 3 })

    expect(card()).toHaveTextContent('比')
    expect(listed()).toEqual(['conj in comparison.', 'prep compared to.'])
    expect(marked()).toEqual(['prep compared to.'])
    expect(within(card()).getByText('prep', { exact: true })).toHaveClass(
      'bg-brand-muted'
    )
    expect(within(card()).getByText('conj', { exact: true })).toHaveClass(
      'bg-muted'
    )
    expect(
      within(card()).getByText('compared to.').closest('li')
    ).not.toHaveClass('border-l-2')
    expect(
      within(card()).getByText('compared to.').closest('li')
    ).toHaveAccessibleDescription('Matches this context')
    expect(card()).not.toHaveTextContent('this fits')
  })

  it.each(['en', 'zh-Hans'] as const)(
    'colours only the selected same-POS %s badge',
    async language => {
      assumed = language
      dictionary = () => ({
        success: true,
        ecp:
          language === 'en'
            ? english([
                ['noun', 'one'],
                ['n.', 'two'],
              ])
            : {
                English: 'than',
                Chinese: 'n. one\nn. two',
                ExplanationLanguage: language,
              },
      })
      context = () => ({ success: true, chinese: 'Context gloss', sense: 2 })
      await lookUpThan()
      await waitFor(() => expect(marked()).toEqual(['noun two']))
      const badges = within(card()).getAllByTestId('definition-pos')
      expect(badges[0]).toHaveClass('bg-muted')
      expect(badges[1]).toHaveClass('bg-brand-muted')
    }
  )

  it.each(['en', 'zh-Hans'] as const)(
    'emphasizes unlabeled %s senses only with a valid competing pick',
    async language => {
      assumed = language
      dictionary = () => ({
        success: true,
        ecp:
          language === 'en'
            ? english([
                ['', 'plain'],
                ['noun', 'other'],
              ])
            : {
                English: 'than',
                Chinese: 'plain\nn. other',
                ExplanationLanguage: language,
              },
      })
      context = () => ({ success: true, chinese: 'Context gloss', sense: 1 })
      await lookUpThan()
      await waitFor(() => expect(marked()).toEqual(['plain']))
      const plain = within(card()).getByText('plain')
      expect(plain).toHaveClass('text-brand')
      expect(
        within(plain.closest('li')!).queryByTestId('definition-pos')
      ).toBeNull()
    }
  )

  it.each(['single', 'stale', 'missing'])(
    'keeps unlabeled senses neutral for a %s pick',
    async scenario => {
      const senses = [
        { pos: '', gloss: 'plain' },
        { pos: 'noun', gloss: 'other' },
      ]
      panelChrome.seedSession({
        [panelHistoryKey(TAB)]: {
          ...emptyPanelHistory(),
          entries: [
            {
              kind: 'word',
              word: 'than',
              key: 'than',
              explanationLanguage: 'en',
              senses: scenario === 'single' ? senses.slice(0, 1) : senses,
              dictionaryStatus: 'loaded',
              contextStatus: 'loaded',
              contextChinese: 'Context gloss',
              contextSense:
                scenario === 'missing'
                  ? undefined
                  : {
                      pick: 1,
                      senses:
                        scenario === 'single'
                          ? [': plain']
                          : [': old', 'noun: other'],
                    },
            },
          ],
        },
      })
      render(<SidePanel />)
      const plain = await screen.findByText('plain')
      expect(plain).not.toHaveClass('text-brand')
      expect(marked()).toEqual([])
    }
  )

  it('shows a folded pick in the second place, keeping the first', async () => {
    context = () => ({ success: true, chinese: '那时', why: '', sense: 4 })
    await lookUpThan()

    await waitFor(() => expect(marked()).toEqual(['adv then.']))
    expect(listed()).toEqual(['conj in comparison.', 'adv then.'])
    fireEvent.click(toggle())
    expect(listed()).toEqual([
      'conj in comparison.',
      'adv then.',
      'conj rather.',
      'prep compared to.',
    ])
  })

  it('shows no mark when the model gave no sense, or the context failed', async () => {
    context = () => ({ success: true, chinese: '比', why: '' })
    await lookUpThan()
    await waitFor(() => expect(card()).toHaveTextContent('比'))
    expect(marked()).toEqual([])
    expect(listed()).toEqual(['conj in comparison.', 'prep compared to.'])
  })

  it('shows the fixed selection without a mark after a failure', async () => {
    context = () => ({ success: false, error: 'AI unavailable' })
    await lookUpThan()
    await screen.findByTestId('sidepanel-context-error-than')
    expect(marked()).toEqual([])
    expect(listed()).toEqual(['conj in comparison.', 'prep compared to.'])
  })

  it('marks a pick stored in the session when the panel reopens', async () => {
    panelChrome.seedSession({
      [panelHistoryKey(TAB)]: {
        ...emptyPanelHistory(),
        entries: [
          {
            kind: 'word',
            word: 'than',
            key: 'than',
            explanationLanguage: 'en',
            senses: SENSES.map(([pos, gloss]) => ({ pos, gloss })),
            dictionaryStatus: 'loaded',
            contextStatus: 'loaded',
            contextChinese: '那时',
            contextLanguage: 'en',
            contextSense: { pick: 4, senses: LIST },
          },
        ],
      },
    })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-than')

    expect(marked()).toEqual(['adv then.'])
  })

  it('does not mark a stored pick whose list no longer matches the card', async () => {
    panelChrome.seedSession({
      [panelHistoryKey(TAB)]: {
        ...emptyPanelHistory(),
        entries: [
          {
            kind: 'word',
            word: 'than',
            key: 'than',
            explanationLanguage: 'en',
            senses: SENSES.map(([pos, gloss]) => ({ pos, gloss })),
            dictionaryStatus: 'loaded',
            contextStatus: 'loaded',
            contextChinese: '那时',
            contextLanguage: 'en',
            contextSense: { pick: 4, senses: [...LIST].reverse() },
          },
        ],
      },
    })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-than')

    expect(marked()).toEqual([])
    expect(listed()).toEqual(['conj in comparison.', 'prep compared to.'])
  })

  it('marks a whole Chinese line, including a folded one', async () => {
    assumed = 'zh-Hans'
    dictionary = () => ({
      success: true,
      ecp: {
        English: 'than',
        Chinese: CHINESE,
        ExplanationLanguage: 'zh-Hans',
      },
    })
    context = message => {
      expect(message.dictionarySenses).toEqual([
        'conj. 比; 除…外；与其',
        'conj. 就',
        'prep. 比；超过',
        'adv. 当时',
      ])
      return { success: true, chinese: '那时', why: '', sense: 4 }
    }
    await lookUpThan()

    await waitFor(() => expect(marked()).toEqual(['adv 当时']))
    expect(listed()).toEqual(['conj 比; 除…外；与其', 'adv 当时'])
  })
})

const REORDERED = [SENSES[0], SENSES[2], SENSES[1], SENSES[3], SENSES[4]]

describe('retry, timeout and live page refreshes', () => {
  const refresh = (senses = SENSES, eventId = 'evt-refresh') =>
    page(
      latestPageWordKey(TAB),
      { word: 'than', ecp: english(senses) },
      eventId
    )

  it('a reply from before a timeout and retry cannot restore a mark', async () => {
    const stale = hold()
    const fresh = hold()
    let calls = 0
    context = () => (++calls === 1 ? stale.promise : fresh.promise)
    const now = Date.now()
    const { unmount } = render(<SidePanel />)
    await page(
      pendingSentenceKey(TAB),
      { word: 'than', sentence: SENTENCE },
      'evt-than'
    )
    await screen.findByTestId('sidepanel-card-than')
    await waitFor(() => expect(calls).toBe(1))
    unmount()

    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 121_000)
    try {
      render(<SidePanel />)
      fireEvent.click(await screen.findByTestId('sidepanel-retry-context-than'))
      await waitFor(() => expect(calls).toBe(2))

      await stale.reply({ success: true, chinese: '旧', why: '', sense: 3 })
      expect(card()).not.toHaveTextContent('旧')
      expect(marked()).toEqual([])

      await fresh.reply({ success: true, chinese: '比', why: '', sense: 1 })
      expect(card()).toHaveTextContent('比')
      expect(marked()).toEqual(['conj in comparison.'])
    } finally {
      clock.mockRestore()
    }
  })

  // A top-level card, as a page lookup leaves it after its context ran.
  const seedTop = (extra: Record<string, unknown>) =>
    panelChrome.seedSession({
      [panelHistoryKey(TAB)]: {
        ...emptyPanelHistory(),
        entries: [
          {
            kind: 'word',
            word: 'than',
            key: 'than',
            explanationLanguage: 'en',
            senses: SENSES.map(([pos, gloss]) => ({ pos, gloss })),
            dictionaryStatus: 'loaded',
            contextSentence: SENTENCE,
            ...extra,
          },
        ],
      },
    })
  const loaded = {
    contextStatus: 'loaded',
    contextChinese: '比',
    contextWhy: '因为',
    contextLanguage: 'en',
    contextSense: { pick: 3, senses: LIST },
  }

  it('a pending reply after a refresh that changed the list shows the gloss and why with no mark', async () => {
    seedTop({ contextStatus: 'error', contextError: 'AI unavailable' })
    const reply = hold()
    context = () => reply.promise
    render(<SidePanel />)
    fireEvent.click(await screen.findByTestId('sidepanel-retry-context-than'))
    await waitFor(() =>
      expect(sentTo('translateWordInContext')).toHaveLength(1)
    )
    await refresh(REORDERED)

    await reply.reply({ success: true, chinese: '比', why: '因为', sense: 3 })

    expect(card()).toHaveTextContent('比')
    expect(card()).toHaveTextContent('因为')
    expect(marked()).toEqual([])
    expect(listed()).toHaveLength(2)
  })

  it('a loaded card keeps its mark across a refresh with the same list', async () => {
    seedTop(loaded)
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-than')
    await waitFor(() => expect(marked()).toEqual(['prep compared to.']))

    await refresh(SENSES)

    expect(marked()).toEqual(['prep compared to.'])
    expect(card()).toHaveTextContent('因为')
  })

  it('a loaded card keeps its gloss and why but drops the mark when a refresh changed the list', async () => {
    seedTop(loaded)
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-card-than')
    await waitFor(() => expect(marked()).toEqual(['prep compared to.']))

    await refresh(REORDERED)

    await waitFor(() => expect(marked()).toEqual([]))
    expect(card()).toHaveTextContent('比')
    expect(card()).toHaveTextContent('因为')
    expect(listed()).toHaveLength(2)
  })
})

describe('the mark on a card a sentence absorbed', () => {
  // A page card for `than`, then the sentence that absorbs it.
  const absorb = async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')
    await page(
      latestPageWordKey(TAB),
      { word: 'than', ecp: english() },
      'evt-page'
    )
    await screen.findByTestId('sidepanel-card-than')
    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: SENTENCE },
      'evt-sentence'
    )
    await waitFor(() =>
      expect(sentTo('translateSentenceWithWords')).toHaveLength(1)
    )
  }

  it('sends each word its list, replaces the second shown sense with a folded pick and keeps an open fold open', async () => {
    const reply = hold()
    combined = () => reply.promise
    await absorb()
    expect(sentTo('translateSentenceWithWords')[0].sentenceWords).toEqual([
      expect.objectContaining({
        word: 'than',
        dictionarySenses: LIST,
        lemmaNote: 'form of than',
      }),
    ])

    fireEvent.click(toggle())
    expect(listed()).toHaveLength(4)

    await reply.reply({
      success: true,
      chinese: '宁迟勿无。',
      words: [{ word: 'than', chinese: '那时', why: '', sense: 4 }],
    })

    expect(card()).toHaveTextContent('那时')
    expect(marked()).toEqual(['adv then.'])
    expect(toggle()).toHaveTextContent('Collapse')
    expect(listed()).toEqual([
      'conj in comparison.',
      'adv then.',
      'conj rather.',
      'prep compared to.',
    ])
  })

  it('collapsed, shows the pick in the second place and the old second sense in the fold', async () => {
    combined = () => ({
      success: true,
      chinese: '宁迟勿无。',
      words: [{ word: 'than', chinese: '那时', why: '', sense: 4 }],
    })
    await absorb()

    await waitFor(() => expect(marked()).toEqual(['adv then.']))
    expect(listed()).toEqual(['conj in comparison.', 'adv then.'])
    fireEvent.click(toggle())
    expect(listed()).toContain('prep compared to.')
  })

  it('passes the original list to the fallback for a missing gloss, and marks a valid fallback pick', async () => {
    combined = () => ({
      success: true,
      chinese: '宁迟勿无。',
      words: [{ word: 'than', chinese: '', why: '' }],
    })
    context = () => ({ success: true, chinese: '比', why: '', sense: 3 })
    await absorb()

    await waitFor(() =>
      expect(sentTo('translateWordInContext')).toHaveLength(1)
    )
    expect(sentTo('translateWordInContext')[0].dictionarySenses).toEqual(LIST)
    await waitFor(() => expect(marked()).toEqual(['prep compared to.']))
  })
})
