// Word cards follow the explanation language they were looked up in
// (ADR-138, ADR-023 Decision 8; #1235).

// jscpd:ignore-start (each test file mocks the config it needs; a jest.mock factory cannot be shared)
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'

jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

import { sendMessageToBackground } from '@/services/api'
import { latestPageWordKey, pendingSentenceKey } from '@/lib/sidePanel'
import { emptyPanelHistory, panelHistoryKey, panelHistoryLockName } from '@/lib/panelHistoryStore'
import {
  sentenceCardId,
  type WordCardData,
  type PanelEntry,
} from '@/lib/panelHistory'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import SidePanel from '../SidePanel'

const TAB = 7
const SENTENCE = 'Cats are great pets.'

const send = sendMessageToBackground as jest.Mock
// jscpd:ignore-end (the shared test header ends here)

type Message = { type: string; word?: string; explanationLanguage?: string }

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => (resolve = r))
  return { promise, resolve }
}

const zhDefinition = (word: string) => ({
  success: true,
  ecp: {
    English: word,
    Chinese: `中文-${word}`,
    Pronunciation: 'greɪt',
    ExplanationLanguage: 'zh-Hans',
  },
})

const enDefinition = (word: string, gloss = `meaning of ${word}`) => ({
  success: true,
  ecp: {
    English: word,
    Chinese: '',
    Pronunciation: '',
    ExplanationLanguage: 'en',
    Senses: [{ pos: 'adj', gloss }],
  },
})

let assumed: 'zh-Hans' | 'en'
let dictionary: (message: Message) => unknown
let context: (message: Message) => unknown
let panelChrome: ReturnType<typeof installPanelHistoryChrome>

const sentTypes = (type: string) =>
  send.mock.calls.filter(([message]) => message.type === type)

const page = (key: string, value: Record<string, unknown>, eventId: string) =>
  act(async () => {
    panelChrome.fireStorageChange(
      { [key]: { newValue: { createdAt: 1, eventId, ...value } } },
      'session'
    )
  })

const selectWord = (text: string) => {
  const el = screen.getByTestId('sidepanel-sentence')
  const node = el.firstChild as Text
  const start = SENTENCE.indexOf(text)
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + text.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent.mouseUp(el)
}

const openSentence = async () => {
  panelChrome.seedSession({
    [pendingSentenceKey(TAB)]: {
      word: '',
      sentence: SENTENCE,
      createdAt: 1,
      eventId: 'evt-sentence',
    },
  })
  render(<SidePanel />)
  await screen.findByTestId('sidepanel-sentence')
  await waitFor(() => expect(screen.getByRole('button', { name: assumed === 'en' ? 'English' : 'Simplified Chinese' })).toHaveAttribute('aria-pressed', 'true'))
}

const greatCards = () => screen.queryAllByTestId('sidepanel-card-great')

const storedWords = (nested = true) => {
  const entries = (
    panelChrome.sessionBag[panelHistoryKey(TAB)] as {
      entries: { words?: Record<string, unknown>[] }[]
    }
  ).entries
  return nested ? entries[0].words ?? [] : entries.map(({ kind: _kind, ...word }: Record<string, unknown>) => word)
}

beforeEach(() => {
  jest.clearAllMocks()
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  CSS.highlights.clear()
  panelChrome = installPanelHistoryChrome({ tabId: TAB, preferencesLanguage: () => assumed })
  assumed = 'zh-Hans'
  dictionary = message =>
    message.explanationLanguage === 'en' ? enDefinition(message.word!) : zhDefinition(message.word!)
  context = () => ({ success: true, chinese: '很棒的' })
  send.mockImplementation(async (message: Message) => {
    switch (message.type) {
      case 'getExplanationLanguage':
        return { success: true, explanationLanguage: assumed }
      case 'translateSentence':
        return { success: true, chinese: '猫是很棒的宠物。' }
      case 'getOneWord':
        return dictionary(message)
      case 'translateWordInContext':
        return context(message)
      default:
        return { success: false }
    }
  })
})

const seedWords = (words: WordCardData[], extra: PanelEntry[] = [], nested = true) => {
  panelChrome.seedSession({
    [panelHistoryKey(TAB)]: {
      ...emptyPanelHistory(),
      entries: nested ? [
        {
          kind: 'sentence',
          id: sentenceCardId(SENTENCE),
          sentence: SENTENCE,
          clickedWord: '',
          status: 'loaded',
          chinese: 'Translation',
          words,
        },
        ...extra,
      ] : [...words.map(word => ({ kind: 'word', ...word })), ...extra],
    },
  })
  render(<SidePanel />)
  return screen
    .findAllByTestId(nested ? 'sidepanel-sentence-words' : 'sidepanel-history-entries')
    .then(lists => lists[0])
}

it.each([['en', true], ['zh-Hans', true], ['en', false], ['zh-Hans', false]] as const)(
  'groups variants with %s first (nested=%s)',
  async (first, nested) => {
    const zh = {
      word: 'great',
      key: 'great',
      dictionaryStatus: 'loaded',
      contextStatus: 'loaded',
      dictionaryChinese: '中文-great',
      contextChinese: '中文-context',
      pronunciation: 'greɪt',
      loadCount: 7,
    }
    const en = {
      ...zh,
      explanationLanguage: 'en',
      contextLanguage: 'en',
      contextChinese: 'English context',
      senses: [{ gloss: 'English gloss' }],
      pronunciationUS: first === 'en' ? '/great/' : undefined,
      pronunciationUK: '/greɪt-uk/',
      loadCount: 3,
    }
    const other = { ...zh, word: 'pets', key: 'pets', pronunciation: 'pets' }
    const words = first === 'en' ? [en, other, zh] : [zh, other, en]
    const list = await seedWords(words as WordCardData[], [], nested)
    expect(within(list).getAllByText('great', { exact: true })).toHaveLength(1)
    expect(
      within(list).getAllByTestId('sidepanel-play-pronunciation-great')
    ).toHaveLength(1)
    expect(list).toHaveTextContent('UK /greɪt-uk/')
    if (first === 'en') expect(list).toHaveTextContent('US /great/')
    expect(list).not.toHaveTextContent('/greɪt/')
    expect(within(list).getAllByTitle('Looked up 7 times')).toHaveLength(2)
    expect(within(list).queryByTitle('Looked up 3 times')).toBeNull()
    expect(within(list).getAllByText('EN', { exact: true })).toHaveLength(2)
    expect(within(list).getAllByText('中', { exact: true })).toHaveLength(2)
    expect(greatCards()[0].nextElementSibling).toBe(greatCards()[1])
    expect(storedWords(nested)).toEqual(words)
    expect(sentTypes('getOneWord')).toHaveLength(0)
    fireEvent.click(
      within(greatCards()[first === 'en' ? 0 : 1]).getByTestId(
        'sidepanel-remove-great'
      )
    )
    await waitFor(() => expect(greatCards()).toHaveLength(1))
    expect(greatCards()[0]).toHaveTextContent('中文-great')
    expect(storedWords(nested)).toEqual(first === 'en' ? [other, zh] : [zh, other])
  }
)

it.each([['loading', true], ['error', true], ['loaded', true], ['loading', false], ['error', false], ['loaded', false]] as const)(
  'keeps the Chinese heading with an English variant that is %s without phonetics (nested=%s)',
  async (dictionaryStatus, nested) => {
    const zh: WordCardData = {
      word: 'great',
      key: 'great',
      dictionaryStatus: 'loaded',
      contextStatus: 'none',
      pronunciation: 'greɪt',
      loadCount: 4,
    }
    const en: WordCardData = {
      word: 'great',
      key: 'great',
      explanationLanguage: 'en',
      dictionaryStatus,
      contextStatus: 'none',
      dictionaryError: 'Unavailable',
      startedAt: Date.now(),
    }
    const list = await seedWords([en, zh], [], nested)
    expect(within(list).getAllByText('great', { exact: true })).toHaveLength(1)
    expect(list).toHaveTextContent('/greɪt/')
    expect(within(list).getByTitle('Looked up 4 times')).toBeVisible()
    expect(
      within(list).getByRole('button', { name: 'Play pronunciation' })
    ).toBeVisible()
    if (dictionaryStatus === 'error')
      expect(list).toHaveTextContent('Unavailable')
    if (dictionaryStatus === 'loading')
      expect(list).toHaveTextContent('Loading dictionary definition...')
  }
)

it.each([true, false])('routes bilingual variant actions to their stored cards (nested=%s)', async nested => {
  const zh: WordCardData = {
    word: 'great',
    key: 'great',
    dictionaryStatus: 'loaded',
    dictionaryChinese: '中文',
    contextStatus: 'none',
  }
  const en: WordCardData = {
    ...zh,
    explanationLanguage: 'en',
    contextStatus: 'error',
    contextError: 'Retry me',
    contextSentence: SENTENCE,
    senses: [
      { gloss: 'a wonderful companion' },
      { gloss: 'large' },
      { gloss: 'important' },
    ],
  }
  const target: WordCardData = { ...zh, word: 'wonderful', key: 'wonderful' }
  const englishTarget: WordCardData = {
    ...target,
    explanationLanguage: 'en',
    senses: [{ gloss: 'excellent' }],
  }
  const list = await seedWords([target, englishTarget, zh, en], [], nested)
  const english = within(greatCards()[1])
  fireEvent.click(english.getByRole('button', { name: 'Expand' }))
  expect(english.getByText('important')).toBeVisible()
  expect(within(greatCards()[0]).queryByText('important')).toBeNull()
  fireEvent.click(english.getByRole('button', { name: 'Retry' }))
  await waitFor(() =>
    expect(sentTypes('translateWordInContext')).toContainEqual([
      expect.objectContaining({ word: 'great', explanationLanguage: 'en' }),
    ])
  )
  fireEvent.click(screen.getByRole('button', { name: 'English' }))
  const gloss = english.getByText('a wonderful companion')
  const select = (start: number, end: number) => {
    const range = document.createRange()
    range.setStart(gloss.firstChild!, start)
    range.setEnd(gloss.firstChild!, end)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.mouseUp(gloss)
  }
  select(2, 11)
  const matches = within(list).getAllByTestId('sidepanel-card-wonderful')
  await waitFor(() => expect(matches[1]).toHaveAttribute('data-flash', 'true'))
  expect(matches[0]).not.toHaveAttribute('data-flash')
  select(12, 21)
  await waitFor(() =>
    expect(sentTypes('translateWordInContext')).toContainEqual([
      expect.objectContaining({
        word: 'companion',
        sentence: 'a wonderful companion',
        explanationLanguage: 'en',
      }),
    ])
  )
  expect(storedWords(nested).map(card => card.word)).toEqual([
    'wonderful',
    'wonderful',
    'great',
    'great',
    'companion',
  ])
})

it('keeps sentence scopes and phrases separate, with no invented phonetics or count', async () => {
  const zh: WordCardData = {
    word: 'great',
    key: 'great',
    dictionaryStatus: 'error',
    contextStatus: 'none',
  }
  const en: WordCardData = { ...zh, explanationLanguage: 'en' }
  const phrase: WordCardData = {
    ...zh,
    word: 'great pets',
    key: 'great pets',
    dictionaryStatus: 'none',
    contextStatus: 'loaded',
    contextChinese: 'phrase',
  }
  const sentence = 'Another great sentence.'
  const list = await seedWords(
    [zh, phrase, en],
    [
      {
        kind: 'sentence',
        sentence,
        id: sentenceCardId(sentence),
        clickedWord: '',
        status: 'loaded',
        chinese: 'Another translation',
        errorMessage: '',
        words: [en],
      },
      { kind: 'word', ...zh },
      { kind: 'word', ...en },
    ]
  )
  expect(within(list).getAllByText('great', { exact: true })).toHaveLength(1)
  expect(within(list).getByText('great pets', { exact: true })).toBeVisible()
  expect(
    within(list).queryByRole('button', { name: 'Play pronunciation' })
  ).toBeNull()
  expect(within(list).queryByTitle(/Looked up/)).toBeNull()
  expect(screen.getAllByText('great', { exact: true })).toHaveLength(3)
})

describe('after the explanation language switched', () => {
  it.each(['English', 'Simplified Chinese'] as const)('reuses both language variants when switching from %s', async first => {
    await openSentence()
    const second = first === 'English' ? 'Simplified Chinese' : 'English'
    for (const [index, language] of [first, second, first].entries()) {
      fireEvent.click(screen.getByRole('button', { name: language }))
      selectWord('great')
      await waitFor(() => expect(greatCards()).toHaveLength(Math.min(index + 1, 2)))
      await waitFor(() => expect(sentTypes('translateWordInContext')).toHaveLength(Math.min(index + 1, 2)))
    }
    await waitFor(() => expect(screen.getByText('meaning of great')).toBeVisible())
    expect(screen.getByText('中文-great')).toBeVisible()
    expect(screen.getByText('猫是很棒的宠物。')).toBeVisible()
    expect(sentTypes('getOneWord')).toHaveLength(2)
    expect(sentTypes('translateWordInContext').map(([message]) => message.explanationLanguage)).toEqual(
      first === 'English' ? ['en', 'zh-Hans'] : ['zh-Hans', 'en']
    )
  })

  it('leaves a top-level card of the other language where it is when a sentence is sent', async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')
    await page(
      latestPageWordKey(TAB),
      { word: 'cats', ecp: zhDefinition('cats').ecp },
      'evt-page'
    )
    await screen.findByTestId('sidepanel-card-cats')

    assumed = 'en'
    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: SENTENCE },
      'evt-sentence'
    )
    await screen.findByTestId('sidepanel-sentence')

    const card = screen.getByTestId('sidepanel-card-cats')
    expect(
      card.closest('[data-testid^="sidepanel-sentence-entry-"]')
    ).toBeNull()
  })
})

describe('a Clear while a history transaction is still pending', () => {
  // Holds the next language query open until `answer` is called.
  const holdLanguageQuery = () => {
    const query = deferred<unknown>()
    const respond = send.getMockImplementation()!
    send.mockImplementation((message: Message) =>
      message.type === 'getExplanationLanguage'
        ? query.promise
        : respond(message)
    )
    return () =>
      act(async () =>
        query.resolve({ success: true, explanationLanguage: assumed })
      )
  }

  it('clears the word clicked before it, and Undo brings the word back', async () => {
    await openSentence()
    const held = deferred<void>()
    const lock = navigator.locks.request(panelHistoryLockName(TAB), () => held.promise)
    fireEvent.click(screen.getByRole('button', { name: 'English' }))
    selectWord('great')
    fireEvent.click(screen.getByRole('button', { name: 'Simplified Chinese' }))
    fireEvent.click(screen.getByTestId('sidepanel-clear-all'))
    await act(async () => { held.resolve(); await lock })

    const undo = await screen.findByTestId('sidepanel-undo-clear')
    expect(greatCards()).toHaveLength(0)

    fireEvent.click(undo)
    await waitFor(() => expect(greatCards()).toHaveLength(1))
    expect(storedWords()[0]).toMatchObject({ explanationLanguage: 'en' })
  })

  it('clears the sentence sent before it, and Undo brings the sentence back', async () => {
    await openSentence()
    const answer = holdLanguageQuery()

    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: 'Dogs are loyal.' },
      'evt-second'
    )
    fireEvent.click(screen.getByTestId('sidepanel-clear-all'))
    await answer()

    const undo = await screen.findByTestId('sidepanel-undo-clear')
    expect(screen.queryAllByTestId('sidepanel-sentence')).toHaveLength(0)

    fireEvent.click(undo)
    await waitFor(() =>
      expect(screen.getAllByTestId('sidepanel-sentence')).toHaveLength(2)
    )
  })
})

describe('a definition arriving after the current language changed', () => {
  // A Chinese sentence that holds an English card of "great" from before; a
  // click in the sentence makes a Chinese card, with a pending answer.
  const olderCard = async () => {
    panelChrome.seedSession({
      [panelHistoryKey(TAB)]: {
        ...emptyPanelHistory(),
        nextToken: 3,
        entries: [
          {
            kind: 'sentence',
            id: sentenceCardId(SENTENCE),
            sentence: SENTENCE,
            clickedWord: '',
            status: 'loaded',
            chinese: '猫是很棒的宠物。',
            chineseLanguage: 'zh-Hans',
            errorMessage: '',
            words: [
              {
                word: 'great',
                key: 'great',
                explanationLanguage: 'en',
                senses: [{ pos: 'adj', gloss: 'older gloss' }],
                dictionaryStatus: 'loaded',
                contextStatus: 'loaded',
                contextChinese: 'older meaning',
              },
            ],
          },
        ],
      },
    })
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-sentence')
    await waitFor(() => expect(greatCards()).toHaveLength(1))
  }

  // Seeds the older card, clicks "great" with its dictionary answer held back,
  // and returns the resolver once both cards show.
  const clickWithHeldAnswer = async () => {
    await olderCard()
    const answer = deferred<unknown>()
    dictionary = () => answer.promise
    context = () => ({ success: true, chinese: 'new meaning' })

    selectWord('great')
    await waitFor(() => expect(greatCards()).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: 'English' }))
    return () => act(async () => answer.resolve(zhDefinition('great')))
  }

  it('keeps both cards and finishes the chain in the captured language', async () => {
    const resolveAnswer = await clickWithHeldAnswer()
    await resolveAnswer()
    await screen.findByText('new meaning')
    expect(greatCards()).toHaveLength(2)
    expect(screen.getByText('older meaning')).toBeVisible()
    expect(screen.getByText('中文-great')).toBeVisible()
    expect(sentTypes('translateWordInContext')[0][0]).toMatchObject({ explanationLanguage: 'zh-Hans' })
  })

  it('drops a delayed answer after removing its variant', async () => {
    const resolveAnswer = await clickWithHeldAnswer()
    fireEvent.click(screen.getByRole('button', { name: 'Remove great (中)' }))
    await waitFor(() => expect(greatCards()).toHaveLength(1))
    await resolveAnswer()
    expect(greatCards()).toHaveLength(1)
    expect(screen.getByText('older meaning')).toBeVisible()
    expect(sentTypes('translateWordInContext')).toHaveLength(0)
  })

  it('waits for Undo after a Clear, then continues on the restored card', async () => {
    const resolveAnswer = await clickWithHeldAnswer()
    fireEvent.click(screen.getByTestId('sidepanel-clear-all'))
    await screen.findByTestId('sidepanel-undo-clear')
    await resolveAnswer()
    expect(sentTypes('translateWordInContext')).toHaveLength(0)

    fireEvent.click(screen.getByTestId('sidepanel-undo-clear'))

    await waitFor(() =>
      expect(screen.getByText('new meaning')).toBeVisible()
    )
    expect(greatCards()).toHaveLength(2)
    expect(screen.getByText('中文-great')).toBeVisible()
    expect(sentTypes('translateWordInContext')).toHaveLength(1)
  })
})

describe('an English word card', () => {
  const mirror = (ecp: Record<string, unknown>) =>
    page(latestPageWordKey(TAB), { word: 'went', ecp }, 'evt-went')

  it('shows at most 8 senses with examples, the lemma note and both labelled pronunciations', async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')
    await mirror({
      English: 'went',
      Chinese: '',
      Pronunciation: 'ecdict-ipa',
      ExplanationLanguage: 'en',
      LemmaNote: 'past tense of go',
      PronunciationUS: '/wɛnt/',
      PronunciationUK: '/wɛnʔ/',
      Senses: Array.from({ length: 10 }, (_, i) => ({
        pos: 'verb',
        gloss: `gloss ${i + 1}.`,
        example: `example ${i + 1}.`,
      })),
    })

    const card = await screen.findByTestId('sidepanel-card-went')
    fireEvent.click(within(card).getByTestId('sidepanel-toggle-meaning-went'))
    const senses = within(card).getAllByTestId('sidepanel-sense')
    expect(senses).toHaveLength(8)
    expect(senses[0]).toHaveTextContent('verb gloss 1.example 1.')
    expect(senses[7]).toHaveTextContent('gloss 8.')
    expect(card).toHaveTextContent('past tense of go')
    expect(card).toHaveTextContent('US /wɛnt/ · UK /wɛnʔ/')
    expect(card).not.toHaveTextContent('//')
    expect(card).not.toHaveTextContent('ecdict-ipa')
  })

  it('offers the speaker', async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')

    await mirror({
      English: 'went',
      Chinese: '',
      Pronunciation: '',
      ExplanationLanguage: 'en',
      Senses: [],
    })

    expect(
      await screen.findByTestId('sidepanel-play-pronunciation-went')
    ).toBeInTheDocument()
  })
})

// The definition each AI request carries to the model (ADR-139).
describe('the dictionary definition sent with an AI request', () => {
  const english = (word: string) => ({
    English: word,
    Chinese: '',
    Pronunciation: '',
    ExplanationLanguage: 'en',
    LemmaNote: `form of ${word}`,
    Senses: [
      { pos: 'adj', gloss: `first ${word}.`, example: 'An example.' },
      { pos: 'noun', gloss: `second ${word}.` },
    ],
  })

  const text = (word: string) =>
    `form of ${word}\nadj: first ${word}.\nnoun: second ${word}.`

  const definitions = () =>
    sentTypes('translateWordInContext').map(
      ([message]) => message.dictionaryDefinition
    )

  beforeEach(() => {
    assumed = 'en'
    dictionary = message => ({ success: true, ecp: english(message.word!) })
    context = () => ({ success: true, chinese: 'very good' })
  })

  it('is the formatted English text on the first request and on Retry', async () => {
    context = () => ({ success: false, error: 'Translation failed' })
    await openSentence()
    selectWord('great')
    await waitFor(() => expect(definitions()).toEqual([text('great')]))

    fireEvent.click(await screen.findByTestId('sidepanel-retry-context-great'))

    await waitFor(() =>
      expect(definitions()).toEqual([text('great'), text('great')])
    )
  })

  it('is the Chinese definition for a Chinese card', async () => {
    assumed = 'zh-Hans'
    dictionary = message => zhDefinition(message.word!)
    await openSentence()
    selectWord('great')

    await waitFor(() => expect(definitions()).toEqual(['中文-great']))
  })

  // A page word card, then the sentence that absorbs it from the history.
  const absorbCats = async () => {
    render(<SidePanel />)
    await screen.findByTestId('sidepanel-empty-state')
    await page(
      latestPageWordKey(TAB),
      { word: 'cats', ecp: english('cats') },
      'evt-page'
    )
    await screen.findByTestId('sidepanel-card-cats')
    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: SENTENCE },
      'evt-sentence'
    )
  }

  it('is the formatted English text for each word of a sentence-with-words request, and for its fallback', async () => {
    const respond = send.getMockImplementation()!
    send.mockImplementation((message: Message) =>
      message.type === 'translateSentenceWithWords'
        ? Promise.resolve({ success: true, chinese: 'Cats.', words: [] })
        : respond(message)
    )

    await absorbCats()

    await waitFor(() =>
      expect(sentTypes('translateSentenceWithWords')).toHaveLength(1)
    )
    expect(sentTypes('translateSentenceWithWords')[0][0].sentenceWords).toEqual(
      [
        {
          word: 'cats',
          dictionaryDefinition: text('cats'),
          dictionarySenses: ['adj: first cats.', 'noun: second cats.'],
          lemmaNote: 'form of cats',
        },
      ]
    )
    await waitFor(() => expect(definitions()).toEqual([text('cats')]))
  })

  it('is the formatted English text when a loaded sentence takes in another word card', async () => {
    await openSentence()
    await waitFor(() =>
      expect(screen.getByText('猫是很棒的宠物。')).toBeInTheDocument()
    )
    await page(
      latestPageWordKey(TAB),
      { word: 'cats', ecp: english('cats') },
      'evt-page'
    )
    await screen.findByTestId('sidepanel-card-cats')

    await page(
      pendingSentenceKey(TAB),
      { word: '', sentence: SENTENCE },
      'evt-again'
    )

    await waitFor(() => expect(definitions()).toEqual([text('cats')]))
  })
})
