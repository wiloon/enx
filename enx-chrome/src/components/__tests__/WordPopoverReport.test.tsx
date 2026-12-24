import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import WordPopover from '@/components/WordPopover'
import { showAnonymousLookup } from '@/lib/anonymousLookup'
import { SUPPORT_EMAIL } from '@/lib/definitionFeedback'
import { FEEDBACK_TOAST_MS } from '@/lib/feedback'
import {
  currentWordAtom,
  errorAtom,
  isTranslatingAtom,
  lookupNoticeAtom,
  sessionUnverifiedAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

// jscpd:ignore-start (the module mocks every WordPopover test file repeats)
jest.mock('@/lib/aiLookup', () => ({
  billingUrl: (src: string) => `https://enx.example.test/billing?src=${src}`,
  stopAutomaticAiLookup: jest.fn(),
  shouldShowAiNotice: jest.fn().mockResolvedValue(false),
}))
jest.mock('@/lib/serverPreferences', () => ({
  readCachedPreferences: jest.fn().mockResolvedValue(null),
  watchCachedPreferences: jest.fn(() => () => {}),
  fetchPreferences: jest.fn().mockResolvedValue({
    ok: true,
    data: {
      aiWordFallback: { value: null, effective: true, editable: true },
      aiWordFallbackNoticeAck: { value: null, effective: true, editable: true },
    },
  }),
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
  props: Partial<React.ComponentProps<typeof WordPopover>> = {}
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
  return store
}

const showing = (word: WordData) => (store: ReturnType<typeof createStore>) =>
  store.set(currentWordAtom, word)

const entry = () => screen.queryByRole('button', { name: 'Report a problem' })

beforeEach(() => {
  jest.clearAllMocks()
  runtimeSend.mockResolvedValue({ success: true, data: { recorded: true } })
})

describe('WordPopover "Report a problem" entry', () => {
  it.each([false, true])(
    'groups Report before Close (switch shown: %s)',
    async switchShown => {
      await act(async () => {
        renderPopover(showing(ZH), {
          onExplanationLanguageChanged: switchShown ? jest.fn() : undefined,
        })
      })
      const header = within(screen.getByTestId('word-popover-header'))
      const report = header.getByRole('button', { name: 'Report a problem' })
      const close = header.getByRole('button', { name: 'Close' })
      expect(report.nextElementSibling).toBe(close)
      const language = header.queryByRole('group', {
        name: 'Explanation language',
      })
      if (switchShown) {
        expect(language).toBeInTheDocument()
        expect(report.previousElementSibling).toBe(language)
      } else expect(language).toBeNull()
      expect(
        screen.getAllByRole('button', { name: 'Report a problem' })
      ).toEqual([report])
    }
  )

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
      'the signed-out screen',
      (store: ReturnType<typeof createStore>) => {
        store.set(currentWordAtom, ZH)
        store.set(signedOutAtom, true)
      },
    ],
    [
      'an anonymous not-found',
      (store: ReturnType<typeof createStore>) =>
        showAnonymousLookup(store, { outcome: 'not-found' }),
    ],
    [
      'an anonymous daily limit',
      (store: ReturnType<typeof createStore>) =>
        showAnonymousLookup(store, {
          outcome: 'limit-reached',
          message: 'Daily limit reached',
        }),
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

describe('WordPopover "Report a problem" for a found anonymous lookup', () => {
  const found = (store: ReturnType<typeof createStore>) =>
    showAnonymousLookup(store, { outcome: 'found', ecp: ZH } as never)

  it('shows the entry, and opens the two paths instead of the form', () => {
    const onSignIn = jest.fn()
    renderPopover(found, { onSignIn })
    fireEvent.click(entry()!)
    expect(screen.queryByLabelText('Tell us more (optional)')).toBeNull()
    expect(
      screen.getByRole('link', { name: 'support@catglish.com' })
    ).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
    expect(
      screen.getByText('Sign in to report a dictionary issue.')
    ).toBeVisible()
    expect(screen.getByText('Or contact us by email')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  const copyButton = () =>
    screen.getByRole('button', { name: 'Copy support email' })
  const clickCopy = () => act(async () => fireEvent.click(copyButton()))
  const manualCopyGuidance = 'Select the email address and copy it manually.'
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'clipboard'
  )
  const clipboard = (value: unknown) =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value,
    })
  afterEach(() => {
    if (clipboardDescriptor)
      Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
    else Reflect.deleteProperty(navigator, 'clipboard')
    jest.useRealTimers()
  })

  it('copies the exact address and shows a temporary inline confirmation', async () => {
    jest.useFakeTimers()
    const writeText = jest.fn().mockResolvedValue(undefined)
    clipboard({ writeText })
    renderPopover(found)
    fireEvent.click(entry()!)
    await clickCopy()
    expect(writeText).toHaveBeenCalledWith('support@catglish.com')
    expect(screen.getByRole('status')).toHaveTextContent('Copied')
    const confirmation = within(copyButton().parentElement!).getByText('Copied')
    expect(confirmation).toBeVisible()
    act(() => jest.advanceTimersByTime(FEEDBACK_TOAST_MS - 1))
    expect(confirmation).toBeVisible()
    act(() => jest.advanceTimersByTime(1))
    expect(confirmation).not.toBeVisible()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(runtimeSend).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'submitFeedback' })
    )
  })

  it('keeps confirmation for 3,000 ms after a successful retry before the first confirmation expires', async () => {
    jest.useFakeTimers()
    clipboard({
      writeText: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Denied'))
        .mockResolvedValueOnce(undefined),
    })
    renderPopover(found)
    fireEvent.click(entry()!)
    const status = screen.getByRole('status')
    await clickCopy()
    expect(status).toHaveTextContent('Copied')
    act(() => jest.advanceTimersByTime(1_000))
    await clickCopy()
    expect(status).toHaveTextContent(manualCopyGuidance)
    await clickCopy()
    expect(status).toHaveTextContent('Copied')
    act(() => jest.advanceTimersByTime(2_999))
    expect(status).toHaveTextContent('Copied')
    act(() => jest.advanceTimersByTime(1))
    expect(status).toBeEmptyDOMElement()
  })

  it('keeps the copy button focusable and ignores activation during a pending write', async () => {
    let finish!: () => void
    const writeText = jest.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        })
    )
    clipboard({ writeText })
    renderPopover(found)
    fireEvent.click(entry()!)
    const button = copyButton()
    button.focus()
    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toBeEnabled()
    expect(button).toHaveFocus()
    fireEvent.click(button)
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    expect(button).not.toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
  })

  it.each(['unavailable', 'rejected'])(
    'offers manual copy and retry when clipboard is %s',
    async failure => {
      const writeText = jest
        .fn()
        .mockRejectedValueOnce(new Error('Denied'))
        .mockResolvedValue(undefined)
      clipboard(failure === 'unavailable' ? undefined : { writeText })
      renderPopover(found)
      fireEvent.click(entry()!)
      await clickCopy()
      expect(screen.getByRole('status')).toHaveTextContent(manualCopyGuidance)
      const guidance = within(copyButton().parentElement!).getByText(
        'Copy manually',
        { exact: true }
      )
      expect(guidance).toBeVisible()
      expect(
        screen.getByRole('link', { name: 'support@catglish.com' })
      ).toBeVisible()
      if (failure === 'unavailable')
        clipboard({ writeText: jest.fn().mockResolvedValue(undefined) })
      await clickCopy()
      expect(screen.getByRole('status')).toHaveTextContent('Copied')
      expect(guidance).not.toBeVisible()
    }
  )

  it('returns to the definition on Back and sends nothing', () => {
    renderPopover(found)
    fireEvent.click(entry()!)
    expect(screen.queryByText('跑', { exact: false })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByText('跑', { exact: false })).toBeInTheDocument()
    expect(
      runtimeSend.mock.calls.filter(
        ([message]) => message.type === 'submitFeedback'
      )
    ).toHaveLength(0)
  })
})

describe('WordPopover report form', () => {
  const open = () => fireEvent.click(entry()!)
  const sendButton = () => screen.getByRole('button', { name: 'Send' })
  // The worker's answer waits until the returned function is called.
  const holdTheReply = () => {
    let finish: (value: unknown) => void = () => {}
    runtimeSend.mockImplementation(
      () => new Promise(resolve => (finish = resolve))
    )
    return (value: unknown) => finish(value)
  }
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

  it('sends the builder submission with the senses shown when the form opened', async () => {
    renderPopover(showing(EN))
    open()
    fireEvent.click(
      screen.getByLabelText('The explanation is in the wrong language')
    )
    fireEvent.click(sendButton())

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
    // The worker names the extension version and the browser.
    expect(submitted()[0].context).not.toHaveProperty('browser')
  })

  it('submits only the senses that fit on screen when the popover is short', async () => {
    // jsdom has no layout: the content overflows while more than one sense
    // is rendered, as it does in a short viewport.
    const scrollHeight = jest
      .spyOn(Element.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: Element) {
        return this.querySelectorAll('[data-testid="word-popover-sense"]')
          .length > 1
          ? 500
          : 100
      })
    const clientHeight = jest
      .spyOn(Element.prototype, 'clientHeight', 'get')
      .mockReturnValue(100)
    try {
      // The lookup lands after the popover mounted, as it does for a click:
      // only then is the content element there to measure.
      const store = renderPopover(() => {})
      act(() => store.set(currentWordAtom, EN))
      expect(screen.getAllByTestId('word-popover-sense')).toHaveLength(1)
      open()
      fireEvent.click(screen.getByLabelText('Something else'))
      fireEvent.click(sendButton())

      await waitFor(() => expect(submitted()).toHaveLength(1))
      expect(submitted()[0].details.definition).toBe(
        'v To move fast. — I run daily.'
      )
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  })

  it('sends once when two submissions arrive before React commits the pending state', async () => {
    const finish = holdTheReply()
    renderPopover(showing(ZH))
    open()
    fireEvent.click(screen.getByLabelText('Something else'))
    const form = screen.getByTestId('definition-report-form')
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    await act(async () => finish({ success: true }))

    expect(submitted()).toHaveLength(1)
  })

  it('reports the definition the form opened on when a lookup lands before Send', async () => {
    const store = renderPopover(showing(EN))
    open()
    fireEvent.click(screen.getByLabelText('Something else'))
    act(() => {
      store.set(currentWordAtom, {
        ...ZH,
        Id: 'w-other',
        Chinese: '别的释义',
        Origin: 'ai',
      })
    })
    fireEvent.click(sendButton())

    await waitFor(() => expect(submitted()).toHaveLength(1))
    expect(submitted()[0].details).toMatchObject({
      wordId: 'w-run',
      origin: 'wiktionary',
      explanationLanguage: 'en',
      definition: 'v To move fast. — I run daily.\nn An act of running.',
    })
  })

  it('keeps Back off while a report is sending, so the form that sent is the one that closes', async () => {
    const finish = holdTheReply()
    renderPopover(showing(ZH))
    open()
    fireEvent.click(screen.getByLabelText('Something else'))
    fireEvent.click(sendButton())

    const back = await screen.findByRole('button', { name: 'Back' })
    expect(back).toBeDisabled()
    fireEvent.click(back)
    expect(screen.getByTestId('definition-report-form')).toBeInTheDocument()

    await act(async () => finish({ success: true }))
    expect(screen.queryByTestId('definition-report-form')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Thanks — feedback sent'
    )
  })

  it('counts and caps the text in code points, not UTF-16 units', async () => {
    renderPopover(showing(ZH))
    open()
    const box = screen.getByLabelText('Tell us more (optional)')
    fireEvent.change(box, { target: { value: `${'a'.repeat(1998)}😀😀😀` } })

    expect([...(box as HTMLTextAreaElement).value]).toHaveLength(2000)
    expect(screen.getByText('0 characters left')).toBeInTheDocument()
    fireEvent.click(sendButton())

    await waitFor(() => expect(submitted()).toHaveLength(1))
    expect([...submitted()[0].text]).toHaveLength(2000)
  })

  it.each([
    ['an edited URL', 'https://example.com/edited', 'https://example.com/edited'],
    ['a cleared URL', '', ''],
  ])('sends %s', async (_name, typed, sent) => {
    renderPopover(showing(ZH))
    open()
    fireEvent.click(screen.getByLabelText('Something else'))
    fireEvent.change(screen.getByLabelText('Page URL'), {
      target: { value: typed },
    })
    fireEvent.click(sendButton())

    await waitFor(() => expect(submitted()).toHaveLength(1))
    expect(submitted()[0].url).toBe(sent)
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
