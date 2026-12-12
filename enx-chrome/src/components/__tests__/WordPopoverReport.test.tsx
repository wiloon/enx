import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import WordPopover from '@/components/WordPopover'
import { FEEDBACK_TOAST_MS } from '@/lib/feedback'
import {
  anonymousNoticeAtom,
  currentWordAtom,
  errorAtom,
  isTranslatingAtom,
  lookupNoticeAtom,
  sessionUnverifiedAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

// jscpd:ignore-start (the module mocks every WordPopover test file repeats)
jest.mock('@/lib/aiLookup', () => ({
  billingUrl: (src: string) => `https://enx.example.test/billing?src=${src}`,
  stopAutomaticAiLookup: jest.fn(),
  shouldShowAiNotice: jest.fn().mockResolvedValue(false),
}))
jest.mock('@/lib/serverPreferences', () => ({
  fetchPreferences: jest.fn().mockResolvedValue({
    ok: true,
    data: {
      aiWordFallback: { value: null, effective: true, editable: true },
      aiWordFallbackNoticeAck: { value: null, effective: true, editable: true },
    },
  }),
}))
jest.mock('@/components/ExplanationLanguageSwitch', () => ({
  __esModule: true,
  default: () => null,
}))
// jscpd:ignore-end (the mocks end here)

const runtimeSend = chrome.runtime.sendMessage as jest.Mock

const ZH: WordData = {
  Id: 'w-run',
  Key: 'run',
  English: 'run',
  Pronunciation: '',
  Chinese: 'v. 跑',
  WordType: 0,
  Origin: 'ecdict',
}

const EN: WordData = {
  ...ZH,
  Chinese: '',
  ExplanationLanguage: 'en',
  Origin: 'wiktionary',
  Senses: [
    { pos: 'v', gloss: 'To move fast.', example: 'I run daily.' },
    { pos: 'n', gloss: 'An act of running.' },
  ],
}

const MISS: WordData = { ...ZH, Id: undefined, Chinese: '' }

const renderPopover = (
  setUp: (store: ReturnType<typeof createStore>) => void,
  props: { variant?: 'dictionary' | 'hint' } = {}
) => {
  const store = createStore()
  setUp(store)
  render(
    <Provider store={store}>
      <WordPopover
        word="run"
        onClose={jest.fn()}
        onMarkKnown={jest.fn()}
        onOpenSentencePanel={jest.fn()}
        getPageContext={async () => ({
          learningMode: true,
          adapter: 'default',
          articleSource: 'auto',
        })}
        {...props}
      />
    </Provider>
  )
}

const showing = (word: WordData) => (store: ReturnType<typeof createStore>) =>
  store.set(currentWordAtom, word)

const entry = () => screen.queryByRole('button', { name: 'Report a problem' })

beforeEach(() => {
  jest.clearAllMocks()
  runtimeSend.mockResolvedValue({ success: true, data: { recorded: true } })
})

describe('WordPopover "Report a problem" entry', () => {
  it.each([
    ['zh-Hans', ZH],
    ['en', EN],
  ])('shows for a found %s word, with a matching title', (_name, word) => {
    renderPopover(showing(word))
    expect(entry()).toHaveAttribute('title', 'Report a problem')
  })

  it.each([
    ['sessionExpired', { sessionExpired: true }],
    ['sessionUnverified', { sessionUnverified: true }],
  ])('stays with a lookup notice %s', (_name, notice) => {
    renderPopover(store => {
      store.set(currentWordAtom, ZH)
      store.set(lookupNoticeAtom, notice as never)
    })
    expect(entry()).toBeInTheDocument()
  })

  it.each([
    ['a miss', showing(MISS)],
    [
      'an error',
      (store: ReturnType<typeof createStore>) => {
        store.set(currentWordAtom, ZH)
        store.set(errorAtom, 'Lookup failed')
      },
    ],
    [
      'loading',
      (store: ReturnType<typeof createStore>) => {
        store.set(currentWordAtom, ZH)
        store.set(isTranslatingAtom, true)
      },
    ],
    [
      'an anonymous lookup',
      (store: ReturnType<typeof createStore>) => {
        store.set(currentWordAtom, ZH)
        store.set(anonymousNoticeAtom, 'Sign in to save words')
      },
    ],
    [
      'the unverified screen that still holds a definition',
      (store: ReturnType<typeof createStore>) => {
        store.set(currentWordAtom, ZH)
        store.set(sessionUnverifiedAtom, 'lookup')
      },
    ],
  ])('is absent for %s', (_name, setUp) => {
    renderPopover(setUp)
    expect(entry()).toBeNull()
  })

  it('is absent in the hint variant', () => {
    renderPopover(showing(ZH), { variant: 'hint' })
    expect(entry()).toBeNull()
  })
})

describe('WordPopover report form', () => {
  const open = () => fireEvent.click(entry()!)
  const sendButton = () => screen.getByRole('button', { name: 'Send' })
  const submitted = () =>
    runtimeSend.mock.calls
      .filter(([message]) => message.type === 'submitFeedback')
      .map(([message]) => message.feedback)

  it('replaces the definition, and Back returns to it', () => {
    renderPopover(showing(ZH))
    open()
    expect(screen.queryByText('跑', { exact: false })).toBeNull()
    expect(screen.getByLabelText('Tell us more (optional)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByText('跑', { exact: false })).toBeInTheDocument()
  })

  it('follows the enable rule: a category alone enables Send', () => {
    renderPopover(showing(ZH))
    open()
    expect(sendButton()).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Something else'))
    expect(sendButton()).toBeEnabled()
  })

  it('sends the builder submission once for a double click, with the senses shown when the form opened', async () => {
    renderPopover(showing(EN))
    open()
    fireEvent.click(
      screen.getByLabelText('The explanation is in the wrong language')
    )
    const send = sendButton()
    fireEvent.click(send)
    fireEvent.click(send)

    await waitFor(() => expect(submitted()).toHaveLength(1))
    expect(submitted()[0]).toMatchObject({
      kind: 'definition',
      text: '',
      details: {
        word: 'run',
        wordId: 'w-run',
        origin: 'wiktionary',
        explanationLanguage: 'en',
        definition: 'v To move fast. — I run daily.\nn An act of running.',
        category: 'wrong_language',
      },
      context: { learningMode: true, adapter: 'default', articleSource: 'auto' },
    })
  })

  it('returns to the definition with a toast that goes away after 3 seconds', async () => {
    jest.useFakeTimers()
    try {
      renderPopover(showing(ZH))
      open()
      fireEvent.click(screen.getByLabelText('Something else'))
      await act(async () => {
        fireEvent.click(sendButton())
      })

      expect(screen.getByRole('status')).toHaveTextContent(
        'Thanks — feedback sent'
      )
      expect(screen.getByText('跑', { exact: false })).toBeInTheDocument()
      act(() => {
        jest.advanceTimersByTime(FEEDBACK_TOAST_MS)
      })
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })

  it("keeps the form and shows the server's message on a refusal", async () => {
    runtimeSend.mockResolvedValue({
      success: false,
      status: 429,
      error: 'Daily feedback limit reached. Please try again tomorrow.',
    })
    renderPopover(showing(ZH))
    open()
    fireEvent.click(screen.getByLabelText('Something else'))
    fireEvent.click(sendButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Daily feedback limit reached. Please try again tomorrow.'
    )
    expect(screen.getByLabelText('Tell us more (optional)')).toBeInTheDocument()
  })
})
