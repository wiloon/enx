import { act, render, screen } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import WordPopover from '@/components/WordPopover'
import { shouldShowAiNotice } from '@/lib/aiLookup'
import { currentWordAtom } from '@/store/atoms'
import type { WordData } from '@/types'

jest.mock('@/lib/aiLookup', () => ({
  billingUrl: (src: string) => `https://enx.example.test/billing?src=${src}`,
  stopAutomaticAiLookup: jest.fn(),
  lookupWithAi: jest.fn(),
  shouldShowAiNotice: jest.fn(),
  acknowledgeAiNotice: jest.fn(),
}))
jest.mock('@/lib/serverPreferences', () => ({ fetchPreferences: jest.fn() }))
jest.mock('@/components/ExplanationLanguageSwitch', () => ({
  __esModule: true,
  default: () => null,
}))

const word = (overrides: Partial<WordData> = {}): WordData => ({
  Key: 'resilient',
  English: 'resilient',
  Pronunciation: '',
  Chinese: 'adj. 有弹性的',
  LoadCount: 0,
  Known: false,
  WordType: 0,
  ...overrides,
})

function renderPopover(current: WordData | null, raw: string) {
  const store = createStore()
  store.set(currentWordAtom, current)
  render(
    <Provider store={store}>
      <WordPopover
        word={raw}
        onClose={jest.fn()}
        onMarkKnown={jest.fn()}
        onOpenSentencePanel={jest.fn()}
      />
    </Provider>
  )
  return store
}

const dictionaryLink = () =>
  screen.getByRole('link', { name: 'Open in Cambridge Dictionary' })

beforeEach(() => {
  jest.resetAllMocks()
  ;(shouldShowAiNotice as jest.Mock).mockResolvedValue(false)
})

describe('the external dictionary link', () => {
  it('is the book icon alone, named for Cambridge, opening the word in a new tab', () => {
    renderPopover(word(), 'Resilient')

    const link = dictionaryLink()
    expect(link).toHaveAttribute('title', 'Open in Cambridge Dictionary')
    expect(link).toHaveAttribute(
      'href',
      'https://dictionary.cambridge.org/search/direct/?datasetsearch=english-chinese-simplified&q=resilient'
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveTextContent(/^$/)
  })

  it('falls back to the clicked word before a result arrives', () => {
    renderPopover(null, 'Resilient')

    expect(dictionaryLink()).toHaveAttribute(
      'href',
      'https://dictionary.cambridge.org/search/direct/?datasetsearch=english-chinese-simplified&q=Resilient'
    )
  })

  it('follows both explanation language changes for the displayed word', () => {
    const english = word({ ExplanationLanguage: 'en' })
    const chinese = word({ ExplanationLanguage: 'zh-Hans' })
    const store = renderPopover(english, 'Resilient')
    const englishUrl =
      'https://dictionary.cambridge.org/search/direct/?datasetsearch=english&q=resilient'
    const chineseUrl =
      'https://dictionary.cambridge.org/search/direct/?datasetsearch=english-chinese-simplified&q=resilient'

    expect(dictionaryLink()).toHaveAttribute('href', englishUrl)
    act(() => store.set(currentWordAtom, chinese))
    expect(dictionaryLink()).toHaveAttribute('href', chineseUrl)
    act(() => store.set(currentWordAtom, english))
    expect(dictionaryLink()).toHaveAttribute('href', englishUrl)
  })
})

it('labels the sentence translation action and describes where it opens', () => {
  renderPopover(word(), 'resilient')
  const button = screen.getByRole('button', {
    name: 'Translate sentence in side panel',
  })
  expect(button).toHaveTextContent('Translate sentence')
  expect(button).toHaveAttribute(
    'title',
    'Translate this sentence in the side panel'
  )
})
