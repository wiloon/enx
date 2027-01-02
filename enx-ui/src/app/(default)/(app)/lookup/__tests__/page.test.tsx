import { setRuntimeEnv } from '@/test/runtimeEnv'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from '@tanstack/react-query'
import WordLookupPage from '../page'
import { apiService } from '@/services/api'
import { LOOKUP_HANDOFF_KEY, stashLookupHandoff } from '@/lib/lookupHandoff'
import { withBlockedSessionStorage } from '@/test-utils/blockedStorage'
import type { ApiResponse, WordData, WordLookupRecord } from '@/types'

let mockSearchParams = new URLSearchParams()
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}))

jest.mock('@/services/api', () => ({
  apiService: {
    dictionaryEntries: jest.fn(),
    recordWordLookup: jest.fn(),
    aiWord: jest.fn(),
    getPreferences: jest.fn(),
    updatePreferences: jest.fn(),
    pronunciationRecording: jest.fn(),
  },
}))

const mockIsAdmin = jest.fn(() => ({ isAdmin: false, isLoading: false }))
jest.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => mockIsAdmin() }))

const mockLookup = apiService.dictionaryEntries as jest.Mock
const mockRecord = apiService.recordWordLookup as jest.Mock
const mockAi = apiService.aiWord as jest.Mock
const mockPreferences = apiService.getPreferences as jest.Mock

const switchPreference = (
  effective: boolean,
  value: boolean | null = effective
) => ({
  success: true,
  data: {
    explanationLanguageSwitch: { value, effective, editable: true },
    explanationLanguage: { value: 'en', effective: 'en', editable: true },
  },
})

const run: WordData = {
  Id: 'w-run',
  Key: 'run',
  English: 'run',
  Pronunciation: 'rʌn',
  Chinese: 'v. 跑',
  LoadCount: 3,
  Known: true,
  WordType: 0,
}

const found = (word: WordData): ApiResponse<unknown> => ({
  success: true,
  data: [
    {
      ...word,
      Word: word.Key,
      Status: word.Chinese
        ? 'found'
        : ['timeout', 'error'].includes(word.Source ?? '')
          ? 'failed'
          : 'not_found',
    },
  ],
})

const recorded: ApiResponse<WordLookupRecord> = {
  success: true,
  data: { queryCount: 4, known: false },
}

function renderPage(client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <WordLookupPage />
    </QueryClientProvider>
  )
  return client
}

function submit(word: string) {
  fireEvent.change(screen.getByLabelText('Enter English word'), {
    target: { value: word },
  })
  fireEvent.submit(screen.getByLabelText('Enter English word').closest('form')!)
}

afterEach(() => setRuntimeEnv({}))

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  mockSearchParams = new URLSearchParams()
  mockLookup.mockReset()
  mockAi.mockReset()
  mockPreferences.mockReset().mockResolvedValue({ success: true, data: {} })
  ;(apiService.updatePreferences as jest.Mock).mockReset()
  mockIsAdmin.mockReturnValue({ isAdmin: false, isLoading: false })
  mockRecord.mockResolvedValue(recorded)
})

it('looks the word up, records the lookup by the answer’s id and shows the count one on', async () => {
  mockLookup.mockResolvedValue(found(run))
  renderPage()

  submit('Ran')

  expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
  expect(mockLookup).toHaveBeenCalledTimes(1)
  expect(mockLookup).toHaveBeenCalledWith('ran')
  expect(mockRecord).toHaveBeenCalledTimes(1)
  expect(mockRecord).toHaveBeenCalledWith('w-run')
})

it('looks the word up again and counts again when the same word is resubmitted', async () => {
  mockLookup.mockResolvedValueOnce(found(run)).mockResolvedValueOnce(found(run))
  mockRecord.mockResolvedValueOnce(recorded).mockResolvedValueOnce({
    success: true,
    data: { queryCount: 5, known: false },
  })
  renderPage()

  submit('run')
  expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
  submit('run')

  expect(await screen.findByTitle('Looked up 5 times')).toBeInTheDocument()
  expect(mockLookup).toHaveBeenCalledTimes(2)
  expect(mockRecord).toHaveBeenCalledTimes(2)
})

it('sends one lookup for two submits while the first is pending', async () => {
  let answer!: (r: ApiResponse<unknown>) => void
  mockLookup.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  renderPage()

  submit('run')
  await screen.findByRole('button', { name: 'Looking up…' })
  submit('run')
  await act(async () => answer(found(run)))

  expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
  expect(mockLookup).toHaveBeenCalledTimes(1)
  expect(mockRecord).toHaveBeenCalledTimes(1)
})

it('sends nothing on a re-render or when the window regains focus', async () => {
  mockLookup.mockResolvedValue(found(run))
  const client = new QueryClient()
  const { rerender } = render(
    <QueryClientProvider client={client}>
      <WordLookupPage />
    </QueryClientProvider>
  )
  submit('run')
  expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()

  rerender(
    <QueryClientProvider client={client}>
      <WordLookupPage />
    </QueryClientProvider>
  )
  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  await act(async () => {})
  focusManager.setFocused(undefined)

  expect(mockLookup).toHaveBeenCalledTimes(1)
  expect(mockRecord).toHaveBeenCalledTimes(1)
  expect(mockPreferences).toHaveBeenCalledTimes(1)
})

it('says no data was found on a miss and counts nothing', async () => {
  mockLookup.mockResolvedValue(found({ ...run, Chinese: '', Id: '' }))
  renderPage()

  submit('qwzx')

  expect(
    await screen.findByText('No data found for "qwzx"')
  ).toBeInTheDocument()
  expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
  expect(mockRecord).not.toHaveBeenCalled()
})

it('shows a definition the API could not cache, without counting it', async () => {
  mockLookup.mockResolvedValue(found({ ...run, Chinese: 'n. x', Id: '' }))
  renderPage()

  submit('run')

  expect(await screen.findByText('n. x')).toBeInTheDocument()
  expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
  expect(mockRecord).not.toHaveBeenCalled()
})

it.each([
  [
    'a failed lookup',
    { success: false, error: 'Failed to look up', status: 500 },
  ],
  [
    'a 429',
    {
      success: false,
      error: 'Daily lookup limit reached.',
      status: 429,
    },
  ],
])('shows the API message for %s and counts nothing', async (_, response) => {
  mockLookup.mockResolvedValue(response)
  renderPage()

  submit('run')

  const message = await screen.findByText(response.error)
  expect(message).toHaveClass('text-destructive')
  expect(message.textContent).toBe(response.error)
  expect(mockRecord).not.toHaveBeenCalled()
})

it('still shows the definition when recording the lookup fails', async () => {
  mockLookup.mockResolvedValue(found(run))
  mockRecord.mockResolvedValue({
    success: false,
    error: 'Too many requests',
    status: 429,
  })
  renderPage()

  submit('run')

  expect(await screen.findByText('v. 跑')).toBeInTheDocument()
  expect(await screen.findByText('Too many requests')).toBeInTheDocument()
})

function seededClient() {
  const client = new QueryClient()
  client.setQueryData(['word-list', 'all', 'recent', ''], { total: 0 })
  client.setQueryData(['stats-overview'], { vocabulary: 0 })
  return client
}

const invalidated = (client: QueryClient, key: unknown[]) =>
  client.getQueryState(key)?.isInvalidated

it.each([
  ['succeeds', recorded],
  ['fails', { success: false, error: 'Too many requests', status: 429 }],
])(
  'refreshes the Word List and the stats once recording the lookup %s',
  async (_, response) => {
    let settle!: (r: unknown) => void
    mockRecord.mockReturnValue(new Promise((resolve) => (settle = resolve)))
    mockLookup.mockResolvedValue(found(run))
    const client = renderPage(seededClient())

    submit('run')
    expect(await screen.findByText('v. 跑')).toBeInTheDocument()
    expect(invalidated(client, ['word-list', 'all', 'recent', ''])).toBe(false)

    await act(async () => settle(response))

    await waitFor(() =>
      expect(invalidated(client, ['word-list', 'all', 'recent', ''])).toBe(true)
    )
    expect(invalidated(client, ['stats-overview'])).toBe(true)
  }
)

it('refreshes nothing after a miss', async () => {
  mockLookup.mockResolvedValue(found({ ...run, Chinese: '', Id: '' }))
  const client = renderPage(seededClient())

  submit('qwzx')

  expect(
    await screen.findByText('No data found for "qwzx"')
  ).toBeInTheDocument()
  expect(invalidated(client, ['word-list', 'all', 'recent', ''])).toBe(false)
  expect(invalidated(client, ['stats-overview'])).toBe(false)
})

it('holds the card’s place with a skeleton while the lookup is pending', async () => {
  mockLookup.mockReturnValue(new Promise(() => {}))
  renderPage()

  submit('run')

  const button = await screen.findByRole('button', { name: 'Looking up…' })
  expect(button).toBeDisabled()
  expect(screen.getByTestId('word-result-skeleton')).toBeInTheDocument()
  expect(screen.queryByText('Looking up word...')).not.toBeInTheDocument()
})

it.each(['timeout', 'error'])(
  'says the dictionary did not answer in the error colour after a 200 %s, with nothing to count',
  async (Source) => {
    mockIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
    mockLookup.mockResolvedValue(found({ ...run, Chinese: '', Id: '', Source }))
    renderPage()

    submit('run')

    const shown = await screen.findByText(
      "The dictionary didn't answer. Please look it up again."
    )
    expect(shown).toHaveClass('text-destructive')
    expect(screen.queryByText(/No data found/)).not.toBeInTheDocument()
    expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
    expect(mockRecord).not.toHaveBeenCalled()
  }
)

it.each(['miss', undefined, 'later', 'local'])(
  'keeps "No data found" for a miss with Source %s',
  async (Source) => {
    mockLookup.mockResolvedValue(found({ ...run, Chinese: '', Id: '', Source }))
    renderPage()

    submit('qwzx')

    expect(await screen.findByText('No data found for "qwzx"')).toHaveClass(
      'text-muted-foreground'
    )
  }
)

describe('lookup source', () => {
  it.each(['local', 'ecdict'])('shows %s to an admin', async (Source) => {
    mockIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
    mockLookup.mockResolvedValue(found({ ...run, Source }))
    renderPage()

    submit('run')

    expect(await screen.findByTitle('Lookup source')).toHaveTextContent(
      new RegExp(`^${Source}$`)
    )
  })

  it.each(['local', 'ecdict'])(
    'does not show %s to an ordinary user',
    async (Source) => {
      mockLookup.mockResolvedValue(found({ ...run, Source }))
      renderPage()

      submit('run')

      expect(await screen.findByText('v. 跑')).toBeInTheDocument()
      expect(screen.queryByTitle('Lookup source')).not.toBeInTheDocument()
    }
  )

  it.each([undefined, 'later', 'miss', 'timeout'])(
    'shows nothing to an admin for Source %s',
    async (Source) => {
      mockIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
      mockLookup.mockResolvedValue(found({ ...run, Source }))
      renderPage()

      submit('run')

      expect(await screen.findByText('v. 跑')).toBeInTheDocument()
      expect(screen.queryByTitle('Lookup source')).not.toBeInTheDocument()
    }
  )
})

it('shows an admin a found result with no Clear button', async () => {
  mockIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
  mockLookup.mockResolvedValue(found(run))
  renderPage()

  submit('run')

  expect(await screen.findByText('v. 跑')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /clear/i })).toBeNull()
})

it('shows the definition without a count while recording is pending', async () => {
  let settle!: (r: unknown) => void
  mockLookup.mockResolvedValue(found(run))
  mockRecord.mockReturnValue(
    new Promise((resolve) => {
      settle = resolve
    })
  )
  renderPage()
  submit('run')
  expect(await screen.findByText('v. 跑')).toBeInTheDocument()
  expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
  await act(async () => settle(recorded))
  expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
})
it.each(['Daily lookup limit reached.', 'Too many requests'])(
  'keeps the definition and shows POST 429 message %s',
  async (error) => {
    mockLookup.mockResolvedValue(found(run))
    mockRecord.mockResolvedValue({ success: false, status: 429, error })
    renderPage()
    submit('run')
    expect(await screen.findByText(error)).toBeInTheDocument()
    expect(screen.getByText('v. 跑')).toBeInTheDocument()
    expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(1)
  }
)
const upgradeMessage =
  'Daily dictionary lookup limit reached. Upgrade to Catglish Pro for a much higher daily limit.'
const supportMessage =
  'Daily dictionary lookup limit reached. That is unusually high for a subscription -- please contact support.'
const rateLimitMessage =
  'Too many requests. Please slow down and try again in a moment.'
const upgradeCases: [
  string,
  { error: string; code: string; upgrade?: boolean },
  boolean,
][] = [
  [
    'a free-tier quota 429',
    { code: 'lookup_quota_exceeded', error: upgradeMessage, upgrade: true },
    true,
  ],
  [
    'a subscriber quota 429',
    { code: 'lookup_quota_exceeded', error: supportMessage },
    false,
  ],
  [
    'a quota 429 after a subscription lookup error',
    { code: 'lookup_quota_exceeded', error: upgradeMessage },
    false,
  ],
  [
    'a quota 429 with upgrade false',
    { code: 'lookup_quota_exceeded', error: upgradeMessage, upgrade: false },
    false,
  ],
  [
    'a rate-limit 429',
    { code: 'too_many_requests', error: rateLimitMessage },
    false,
  ],
  [
    'a rate-limit 429 with upgrade true',
    { code: 'too_many_requests', error: rateLimitMessage, upgrade: true },
    false,
  ],
]
describe.each([['definition'], ['recording']])(
  'quota refusal on the %s',
  (path) => {
    it.each(upgradeCases)('for %s', async (_, extra, link) => {
      const refusal = { success: false, status: 429, ...extra }
      if (path === 'definition') mockLookup.mockResolvedValue(refusal)
      else {
        mockLookup.mockResolvedValue(found(run))
        mockRecord.mockImplementation(async () => refusal)
      }
      renderPage()
      submit('run')
      expect(await screen.findByText(refusal.error)).toBeInTheDocument()
      if (path === 'definition') expect(mockRecord).not.toHaveBeenCalled()
      else {
        expect(screen.getByText('v. 跑')).toBeInTheDocument()
        expect(mockRecord).toHaveBeenCalledTimes(1)
      }
      const billing = screen.queryByRole('link', { name: 'See plans' })
      if (link) expect(billing).toHaveAttribute('href', '/billing')
      else expect(billing).not.toBeInTheDocument()
    })
  }
)
it('shows quota refusal without the payment link in China', async () => {
  setRuntimeEnv({ EDITION: 'cn' })
  mockLookup.mockResolvedValue({
    success: false,
    status: 429,
    code: 'lookup_quota_exceeded',
    error: 'Quota reached.',
    upgrade: true,
  })
  renderPage()
  submit('run')
  expect(await screen.findByText('Quota reached.')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull()
})
it.each([404, 500, 'network'])(
  'silently retains the definition on recording failure %s',
  async (status) => {
    mockLookup.mockResolvedValue(found(run))
    if (status === 'network') mockRecord.mockRejectedValue(new Error('network'))
    else
      mockRecord.mockResolvedValue({ success: false, status, error: 'Failed' })
    const client = renderPage(seededClient())
    submit('run')
    expect(await screen.findByText('v. 跑')).toBeInTheDocument()
    await waitFor(() =>
      expect(invalidated(client, ['stats-overview'])).toBe(true)
    )
    expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
    expect(screen.queryByText('Failed')).not.toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(1)
  }
)
it('ignores an earlier recording response after another submit', async () => {
  let first!: (r: unknown) => void
  let second!: (r: unknown) => void
  mockLookup
    .mockResolvedValueOnce(found(run))
    .mockResolvedValueOnce(
      found({ ...run, Id: 'w-walk', English: 'walk', Chinese: 'v. 行走' })
    )
  mockRecord
    .mockReturnValueOnce(
      new Promise((resolve) => {
        first = resolve
      })
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        second = resolve
      })
    )
  renderPage()
  submit('run')
  await screen.findByText('v. 跑')
  submit('walk')
  await screen.findByText('v. 行走')
  await act(async () =>
    second({ success: true, data: { queryCount: 8, known: false } })
  )
  await act(async () => first(recorded))
  expect(screen.getByText('walk')).toBeInTheDocument()
  expect(screen.getByTitle('Looked up 8 times')).toBeInTheDocument()
  expect(screen.queryByTitle('Looked up 4 times')).not.toBeInTheDocument()
})

// ADR-103 Decision 1: the 中 / EN switch.
describe('explanation language switch', () => {
  type Language = 'en' | 'zh-Hans'

  const entry = (fields: Record<string, unknown>): ApiResponse<unknown> => ({
    success: true,
    data: [fields],
  })
  const definition = (
    language: Language,
    text: string,
    extra: Record<string, unknown> = {}
  ) =>
    entry({
      Status: 'found',
      Id: 'w-run',
      English: 'run',
      ExplanationLanguage: language,
      ...(language === 'en'
        ? { Senses: [{ pos: 'verb', gloss: text }] }
        : { Chinese: text }),
      ...extra,
    })
  const english = definition('en', 'to move fast on foot')
  const chinese = definition('zh-Hans', 'v. 跑')
  const miss = (language?: Language) =>
    entry({ Status: 'not_found', ExplanationLanguage: language })
  const noAnswer = (language?: Language) =>
    entry({ Status: 'failed', ExplanationLanguage: language })

  const group = () =>
    screen.queryByRole('group', { name: 'Explanation language' })
  const zh = () => screen.getByRole('button', { name: '中' })
  const en = () => screen.getByRole('button', { name: 'EN' })
  const selected = () =>
    [zh(), en()]
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.textContent)
  const press = async (button: HTMLElement) => {
    await act(async () => {
      fireEvent.click(button)
    })
  }
  const search = async (word: string) => {
    await act(async () => submit(word))
  }
  const deferred = () => {
    let resolve!: (r: unknown) => void
    const promise = new Promise((r) => (resolve = r))
    return { promise, resolve }
  }
  const expectBothDisabled = (disabled: boolean) => {
    for (const button of [zh(), en()]) {
      if (disabled) expect(button).toBeDisabled()
      else expect(button).toBeEnabled()
    }
  }

  it('shows no switch and reads no preference before the first search', async () => {
    renderPage()
    await act(async () => {})

    expect(group()).not.toBeInTheDocument()
    expect(apiService.getPreferences).not.toHaveBeenCalled()
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it.each([
    ['enabled', switchPreference(true)],
    ['unset', switchPreference(true, null)],
    ['missing', { success: true, data: {} }],
  ])(
    're-queries in the chosen language with the preference %s',
    async (_, preferences) => {
      mockPreferences.mockResolvedValue(preferences)
      mockLookup.mockResolvedValueOnce(english).mockResolvedValue(chinese)
      renderPage()
      await search('run')
      expect(screen.getByText('to move fast on foot')).toBeInTheDocument()
      expect(selected()).toEqual(['EN'])
      fireEvent.change(screen.getByLabelText('Enter English word'), {
        target: { value: 'walk' },
      })

      await press(zh())

      expect(mockLookup).toHaveBeenLastCalledWith('run', 'zh-Hans')
      expect(screen.getByText('v. 跑')).toBeInTheDocument()
      expect(screen.queryByText('to move fast on foot')).not.toBeInTheDocument()
      expect(selected()).toEqual(['中'])
      expect(screen.getByLabelText('Enter English word')).toHaveValue('walk')
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(mockRecord).toHaveBeenCalledTimes(1)
      expect(mockRecord).toHaveBeenCalledWith('w-run')
      expect(apiService.updatePreferences).not.toHaveBeenCalled()
      // Only the one post-result read that governs both controls.
      expect(apiService.getPreferences).toHaveBeenCalledTimes(1)
    }
  )

  it('does not read again for the language already selected', async () => {
    mockLookup.mockResolvedValue(english)
    renderPage()
    await search('run')

    await press(en())

    expect(mockLookup).toHaveBeenCalledTimes(1)
  })

  it('keeps the chosen language for later submissions until the page is reloaded', async () => {
    mockLookup.mockResolvedValueOnce(english).mockResolvedValue(chinese)
    const client = new QueryClient()
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <WordLookupPage />
      </QueryClientProvider>
    )
    await search('run')
    await press(zh())

    await search('walk')

    expect(mockLookup).toHaveBeenLastCalledWith('walk', 'zh-Hans')
    expect(selected()).toEqual(['中'])
    expect(mockRecord).toHaveBeenCalledTimes(2)
    expect(mockPreferences).toHaveBeenCalledTimes(1)

    unmount()
    mockLookup.mockResolvedValue(english)
    mockPreferences.mockResolvedValue(switchPreference(false))
    renderPage(client)
    expect(group()).not.toBeInTheDocument()
    await search('run')

    expect(mockLookup.mock.calls.at(-1)).toEqual(['run'])
    expect(screen.getByText('to move fast on foot')).toBeInTheDocument()
    expect(group()).not.toBeInTheDocument()
    expect(mockPreferences).toHaveBeenCalledTimes(2)
  })

  it('starts the fresh read on a no-answer response', async () => {
    const answer = deferred()
    mockLookup.mockReturnValueOnce(answer.promise)
    renderPage()
    await search('run')
    expect(mockPreferences).not.toHaveBeenCalled()

    await act(async () => answer.resolve(noAnswer()))

    expect(screen.getByText(/The dictionary didn't answer/)).toBeInTheDocument()
    expect(mockPreferences).toHaveBeenCalledTimes(1)
    expect(group()).toBeInTheDocument()
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it('cannot switch while a definition or its recording is pending', async () => {
    const read = deferred()
    const recording = deferred()
    const again = deferred()
    mockLookup.mockResolvedValueOnce(english).mockReturnValueOnce(read.promise)
    renderPage()
    await search('run')
    mockRecord.mockReturnValue(recording.promise)
    mockLookup.mockReset()
    mockLookup
      .mockReturnValueOnce(read.promise)
      .mockReturnValueOnce(again.promise)

    // A form read.
    await search('run')
    expectBothDisabled(true)
    await press(zh())
    expect(mockLookup).toHaveBeenCalledTimes(1)

    // Its recording.
    await act(async () => read.resolve(english))
    expectBothDisabled(true)
    await press(zh())
    expect(mockLookup).toHaveBeenCalledTimes(1)
    await act(async () => recording.resolve(recorded))
    expectBothDisabled(false)

    // A switch read.
    await press(zh())
    expectBothDisabled(true)
    expect(screen.getByTestId('word-result-skeleton')).toBeInTheDocument()
    await press(en())
    expect(mockLookup).toHaveBeenCalledTimes(2)
    await act(async () => again.resolve(chinese))
    expectBothDisabled(false)
  })

  it('lets a new search replace a pending switch read', async () => {
    const late = deferred()
    mockLookup
      .mockResolvedValueOnce(english)
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(definition('zh-Hans', 'v. 行走', { Id: 'w-walk' }))
    renderPage()
    await search('run')
    await press(zh())

    await search('walk')

    expect(mockLookup).toHaveBeenLastCalledWith('walk', 'zh-Hans')
    expect(screen.getByText('v. 行走')).toBeInTheDocument()
    await act(async () => late.resolve(chinese))
    expect(screen.getByText('v. 行走')).toBeInTheDocument()
    expect(screen.queryByText('v. 跑')).not.toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(2)
  })

  it('keeps the quota refusal and its link across switches without recording again', async () => {
    const message = 'Daily dictionary lookup limit reached.'
    mockRecord.mockResolvedValue({
      success: false,
      status: 429,
      error: message,
      code: 'lookup_quota_exceeded',
      upgrade: true,
    })
    mockLookup
      .mockResolvedValueOnce(english)
      .mockResolvedValueOnce(chinese)
      .mockResolvedValueOnce(miss('en'))
      .mockResolvedValueOnce(chinese)
    renderPage()
    await search('run')
    const expectRefusal = () => {
      expect(screen.getByText(message)).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'See plans' })
      ).toBeInTheDocument()
    }

    await press(zh())
    expectRefusal()
    await press(en())
    expect(screen.getByText('No data found for "run"')).toBeInTheDocument()
    expect(selected()).toEqual(['EN'])
    await press(zh())

    expectRefusal()
    expect(mockRecord).toHaveBeenCalledTimes(1)
  })

  it.each<[string, ApiResponse<unknown>, string[]]>([
    ['a miss', miss('en'), ['EN']],
    ['a no-answer', noAnswer('en'), ['EN']],
    ['a no-answer with no language', noAnswer(), []],
    [
      'a definition without an ID',
      definition('en', 'uncached', { Id: undefined }),
      ['EN'],
    ],
  ])(
    'records the first recordable definition a switch yields after %s',
    async (_, first, initially) => {
      mockLookup
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(chinese)
        .mockResolvedValueOnce(english)
      renderPage()
      await search('run')
      expect(selected()).toEqual(initially)
      expect(mockRecord).not.toHaveBeenCalled()

      await press(zh())

      expect(mockRecord).toHaveBeenCalledTimes(1)
      expect(mockRecord).toHaveBeenCalledWith('w-run')
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      await press(en())
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(mockRecord).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    ['refused', { success: false, status: 429, error: 'Too many requests' }],
    ['a server error', { success: false, status: 500, error: 'Failed' }],
    ['lost on the network', new Error('network')],
  ])('sends a recording that was %s only once', async (_, outcome) => {
    if (outcome instanceof Error) mockRecord.mockRejectedValue(outcome)
    else mockRecord.mockResolvedValue(outcome)
    mockLookup.mockResolvedValueOnce(english).mockResolvedValue(chinese)
    renderPage()
    await search('run')

    await press(zh())

    expect(screen.getByText('v. 跑')).toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(1)
  })

  const quota429 = {
    success: false,
    status: 429,
    error: 'Daily dictionary lookup limit reached.',
    code: 'lookup_quota_exceeded',
    upgrade: true as const,
  }

  it.each<[string, ApiResponse<unknown> | Error, string, boolean]>([
    ['a quota 429', quota429, quota429.error, true],
    [
      'a 500',
      { success: false, status: 500, error: 'Dictionary lookup failed' },
      'Dictionary lookup failed',
      false,
    ],
    [
      'a network failure',
      { success: false, error: 'Cannot reach the server.' },
      'Cannot reach the server.',
      false,
    ],
    [
      'a failure with no message',
      { success: false },
      'Failed to look up the word',
      false,
    ],
    ['a rejected request', new Error('x'), 'Failed to look up the word', false],
  ])(
    'shows %s on a switch with nothing selected, then recovers the count',
    async (_, failure, message, link) => {
      mockLookup.mockResolvedValueOnce(english)
      if (failure instanceof Error) mockLookup.mockRejectedValueOnce(failure)
      else mockLookup.mockResolvedValueOnce(failure)
      mockLookup.mockResolvedValueOnce(english)
      renderPage()
      await search('run')

      await press(zh())

      expect(screen.getByText(message)).toHaveClass('text-destructive')
      expect(screen.queryByRole('link', { name: 'See plans' }) !== null).toBe(
        link
      )
      expect(screen.queryByText('to move fast on foot')).not.toBeInTheDocument()
      expect(screen.queryByTitle(/^Looked up/)).not.toBeInTheDocument()
      expect(selected()).toEqual([])
      expectBothDisabled(false)

      await press(en())

      expect(mockLookup).toHaveBeenLastCalledWith('run', 'en')
      expect(screen.queryByText(message)).not.toBeInTheDocument()
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(mockRecord).toHaveBeenCalledTimes(1)
    }
  )

  it('recovers the recording refusal and its link after a failed switch', async () => {
    mockRecord.mockResolvedValue({ ...quota429, error: 'Recording refused.' })
    mockLookup
      .mockResolvedValueOnce(english)
      .mockResolvedValueOnce({ success: false, status: 500, error: 'Boom' })
      .mockResolvedValueOnce(chinese)
    renderPage()
    await search('run')
    await press(zh())
    expect(screen.queryByText('Recording refused.')).not.toBeInTheDocument()

    await press(zh())

    expect(screen.getByText('Recording refused.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(1)
  })

  it('sends the chosen language after a failed switch, hiding the switch if that search fails', async () => {
    mockLookup
      .mockResolvedValueOnce(english)
      .mockResolvedValueOnce({ success: false, status: 500, error: 'Boom' })
      .mockResolvedValueOnce({ success: false, status: 500, error: 'Again' })
    renderPage()
    await search('run')
    await press(zh())

    await search('walk')

    expect(mockLookup).toHaveBeenLastCalledWith('walk', 'zh-Hans')
    expect(screen.getByText('Again')).toBeInTheDocument()
    expect(group()).not.toBeInTheDocument()
  })

  // ADR-129 Decision 3: saving the shown language as the preference.
  describe('save the shown language', () => {
    const prefs = (effective: string): ApiResponse<unknown> => ({
      success: true,
      data: {
        explanationLanguage: { value: effective, effective, editable: true },
      },
    })
    const withCachedPreference = (effective: string) => {
      const client = new QueryClient()
      client.setQueryData(
        ['preferences'],
        (prefs(effective) as { data: unknown }).data
      )
      return client
    }
    const saveButton = (name: string) => screen.queryByRole('button', { name })
    const SAVE_EN = 'Always explain in English'
    const SAVE_ZH = 'Always explain in Chinese'
    const mockGet = apiService.getPreferences as jest.Mock
    const mockPut = apiService.updatePreferences as jest.Mock

    const lookUpWithCachedPreference = async () => {
      mockLookup.mockResolvedValue(english)
      renderPage(withCachedPreference('zh-Hans'))
      await search('run')

      expect(mockGet).toHaveBeenCalledTimes(1)
      expect(group()).not.toBeInTheDocument()
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(saveButton(SAVE_EN)).not.toBeInTheDocument()
    }

    it('offers the shown language when it differs from the fresh preference', async () => {
      const answer = deferred()
      mockLookup.mockReturnValueOnce(answer.promise).mockResolvedValue(english)
      mockGet.mockResolvedValue(prefs('zh-Hans'))
      renderPage()

      await search('run')
      expect(mockGet).not.toHaveBeenCalled()
      await act(async () => answer.resolve(chinese))

      expect(mockGet).toHaveBeenCalledTimes(1)
      expect(saveButton(SAVE_EN)).not.toBeInTheDocument()
      await press(en())
      expect(await screen.findByRole('button', { name: SAVE_EN })).toBeVisible()
      expect(saveButton(SAVE_ZH)).not.toBeInTheDocument()
    })

    it('offers Chinese when the preference is English and a Chinese definition is shown', async () => {
      mockLookup.mockResolvedValue(chinese)
      mockGet.mockResolvedValue(prefs('en'))
      renderPage()

      await search('run')

      expect(await screen.findByRole('button', { name: SAVE_ZH })).toBeVisible()
    })

    it('is hidden on a miss and on a failed read', async () => {
      mockGet.mockResolvedValue(prefs('zh-Hans'))
      mockLookup.mockResolvedValueOnce(miss('en'))
      renderPage()
      await search('xyz')
      await act(async () => {})
      expect(saveButton(SAVE_EN)).not.toBeInTheDocument()

      mockLookup.mockResolvedValueOnce({
        success: false,
        status: 500,
        error: 'Boom',
      })
      await search('abc')
      await act(async () => {})
      expect(saveButton(SAVE_EN)).not.toBeInTheDocument()
    })

    it('stays hidden while the fresh read is pending, whatever a cached entry says', async () => {
      const read = deferred()
      mockGet.mockReturnValue(read.promise)
      await lookUpWithCachedPreference()

      await act(async () => read.resolve(prefs('zh-Hans')))
      expect(await screen.findByRole('button', { name: SAVE_EN })).toBeVisible()
    })

    it('stays hidden when the fresh read fails', async () => {
      mockGet.mockResolvedValue({ success: false, status: 500, error: 'Boom' })
      await lookUpWithCachedPreference()
    })

    it('saves the shown language once, disabled meanwhile, without reading or recording again', async () => {
      const saving = deferred()
      mockLookup.mockResolvedValueOnce(chinese).mockResolvedValue(english)
      mockGet.mockResolvedValue(prefs('zh-Hans'))
      mockPut.mockReturnValue(saving.promise)
      const client = renderPage()
      const invalidate = jest.spyOn(client, 'invalidateQueries')
      await search('run')
      await press(en())
      const button = await screen.findByRole('button', { name: SAVE_EN })
      const reads = mockLookup.mock.calls.length
      const recordings = mockRecord.mock.calls.length
      const wordListInvalidations = () =>
        invalidate.mock.calls.filter(
          ([filters]) =>
            JSON.stringify(filters?.queryKey) === JSON.stringify(['word-list'])
        ).length

      await press(button)
      await waitFor(() => expect(button).toBeDisabled())
      await press(button)

      expect(mockPut).toHaveBeenCalledTimes(1)
      expect(mockPut).toHaveBeenCalledWith({ explanationLanguage: 'en' })
      const before = wordListInvalidations()

      const saved = prefs('en')
      await act(async () => saving.resolve(saved))

      await waitFor(() => expect(saveButton(SAVE_EN)).not.toBeInTheDocument())
      expect(client.getQueryData(['preferences'])).toEqual(
        (saved as { data: unknown }).data
      )
      expect(wordListInvalidations()).toBe(before + 1)
      expect(mockLookup).toHaveBeenCalledTimes(reads)
      expect(mockRecord).toHaveBeenCalledTimes(recordings)
    })

    it('keeps the control enabled with an error when the save fails, and retries', async () => {
      mockLookup.mockResolvedValueOnce(chinese).mockResolvedValue(english)
      mockGet.mockResolvedValue(prefs('zh-Hans'))
      mockPut
        .mockResolvedValueOnce({ success: false, status: 500, error: 'Boom' })
        .mockResolvedValueOnce(prefs('en'))
      renderPage()
      await search('run')
      await press(en())
      await press(await screen.findByRole('button', { name: SAVE_EN }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't save the explanation language."
      )
      expect(screen.getByRole('button', { name: SAVE_EN })).toBeEnabled()

      await press(screen.getByRole('button', { name: SAVE_EN }))

      expect(mockPut).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(saveButton(SAVE_EN)).not.toBeInTheDocument())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })
})

// ADR-145: the AI word fallback on a miss, manual only.
describe('AI word fallback', () => {
  const missWith = (
    extra: Record<string, unknown>,
    language = 'zh-Hans'
  ): ApiResponse<unknown> => ({
    success: true,
    data: [{ Status: 'not_found', ExplanationLanguage: language, ...extra }],
  })
  const aiMiss = (CanUse: boolean, Auto = true, language = 'zh-Hans') =>
    missWith({ AIFallback: { CanUse, Auto } }, language)
  const aiButton = () =>
    screen.queryByRole('button', { name: 'Look up with AI' })
  const notice = () =>
    screen.queryByText(/Only this word was sent to an AI provider/)
  const click = async (button: HTMLElement) => {
    await act(async () => {
      fireEvent.click(button)
    })
  }
  const aiFound = {
    success: true,
    data: {
      found: true,
      word: {
        Id: 'w-z',
        English: 'zorb',
        Chinese: 'n. 球',
        Source: 'ai',
        LoadCount: 1,
      },
    },
  }
  const withMiss = async (response = aiMiss(true)) => {
    mockLookup.mockResolvedValue(response)
    renderPage()
    submit('zorb')
    await screen.findByText('No data found for "zorb"')
  }

  it('offers the button on a usable miss and sends nothing until clicked, even with Auto', async () => {
    await withMiss(aiMiss(true, true))

    expect(aiButton()).toBeEnabled()
    expect(mockAi).not.toHaveBeenCalled()
  })

  it('keeps controls hidden and uses the saved language during and after a delayed disabled preference', async () => {
    let resolve!: (response: ReturnType<typeof switchPreference>) => void
    mockPreferences.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    mockAi.mockResolvedValue(aiFound)
    await withMiss()

    const expectNoControls = () => {
      expect(
        screen.queryByRole('group', { name: 'Explanation language' })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /Always explain in/ })
      ).not.toBeInTheDocument()
    }
    expect(mockPreferences).toHaveBeenCalledTimes(1)
    expectNoControls()
    expect(mockLookup).toHaveBeenCalledWith('zorb')
    expect(aiButton()).toBeEnabled()
    await click(aiButton()!)
    expect(mockAi).toHaveBeenLastCalledWith('zorb')
    expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()

    await act(async () => submit('blorp'))
    expect(mockLookup).toHaveBeenLastCalledWith('blorp')
    expect(mockPreferences).toHaveBeenCalledTimes(2) // Switch preference and AI notice.
    expectNoControls()
    await act(async () => resolve(switchPreference(false)))
    expectNoControls()
    await click(aiButton()!)
    expect(mockAi).toHaveBeenLastCalledWith('blorp')

    mockLookup.mockResolvedValue(
      found({ ...run, ExplanationLanguage: 'zh-Hans' })
    )
    await act(async () => submit('run'))
    expect(mockLookup).toHaveBeenLastCalledWith('run')
    expect(screen.getByText('v. 跑')).toBeInTheDocument()
    expectNoControls()
    expect(mockPreferences).toHaveBeenCalledTimes(2)
  })

  it('uses the saved language for later searches and manual AI after a failed preference read', async () => {
    mockPreferences.mockRejectedValueOnce(new Error('offline'))
    mockAi.mockResolvedValue(aiFound)
    await withMiss()

    await act(async () => submit('blorp'))
    expect(mockLookup).toHaveBeenLastCalledWith('blorp')
    expect(mockPreferences).toHaveBeenCalledTimes(1)
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).not.toBeInTheDocument()
    await click(aiButton()!)

    expect(mockAi).toHaveBeenCalledWith('blorp')
    expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
    expect(mockPreferences).toHaveBeenCalledTimes(2)
  })

  it('shows the found word with the AI marker and no source label, and counts it', async () => {
    mockIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
    mockAi.mockResolvedValue(aiFound)
    await withMiss()

    await click(aiButton()!)

    expect(await screen.findByText('n. 球')).toBeInTheDocument()
    expect(screen.getByTitle('Defined by AI')).toBeInTheDocument()
    expect(screen.queryByTitle('Lookup source')).not.toBeInTheDocument()
    expect(screen.queryByText(/No data found/)).not.toBeInTheDocument()
    expect(mockRecord).toHaveBeenCalledTimes(1)
    expect(mockRecord).toHaveBeenCalledWith('w-z')
  })

  it('sends the word and the language the page shows, after a switch', async () => {
    mockLookup
      .mockResolvedValueOnce(aiMiss(true, false, 'zh-Hans'))
      .mockResolvedValueOnce(aiMiss(true, false, 'en'))
    mockAi.mockResolvedValue(aiFound)
    renderPage()
    submit('zorb')
    await screen.findByText('No data found for "zorb"')
    await click(screen.getByRole('button', { name: 'EN' }))

    await click(aiButton()!)

    expect(mockAi).toHaveBeenCalledTimes(1)
    expect(mockAi).toHaveBeenCalledWith('zorb', 'en')
  })

  it('disables the button while pending, so a double click sends one request', async () => {
    mockAi.mockReturnValue(new Promise(() => {}))
    await withMiss()
    const button = aiButton()!

    await click(button)
    await click(button)

    expect(mockAi).toHaveBeenCalledTimes(1)
    expect(
      screen.getByRole('button', { name: /Looking up with AI/ })
    ).toBeDisabled()
  })

  it('links to billing instead of a button with CanUse false', async () => {
    await withMiss(aiMiss(false))

    expect(aiButton()).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /subscribe or top up/i })
    ).toHaveAttribute('href', '/billing?src=lookup-miss')
    expect(mockAi).not.toHaveBeenCalled()
  })

  it.each([
    ['a miss without AIFallback', missWith({})],
    [
      'a no-answer entry',
      missWith({ Status: 'failed', AIFallback: { CanUse: true } }),
    ],
    ['a network error', { success: false, error: 'Cannot reach the server.' }],
  ])('shows no button for %s', async (_, response) => {
    mockLookup.mockResolvedValue(response)
    renderPage()

    submit('zorb')

    await screen.findByText(/No data found|didn't answer|Cannot reach/)
    expect(aiButton()).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /top up/i })).toBeNull()
  })

  it('says the AI has no definition either', async () => {
    mockAi.mockResolvedValue({ success: true, data: { found: false } })
    await withMiss()

    await click(aiButton()!)

    expect(
      await screen.findByText('The AI has no definition for "zorb" either.')
    ).toBeInTheDocument()
    expect(aiButton()).not.toBeInTheDocument()
  })

  it('says credits ran out with a billing link on a 402', async () => {
    mockAi.mockResolvedValue({ success: false, status: 402, error: 'x' })
    await withMiss()

    await click(aiButton()!)

    expect(await screen.findByText(/credits ran out/i)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /top up|subscribe/i })
    ).toHaveAttribute('href', '/billing?src=ai-credit')
  })

  it('shows the server message of a 429, cooldown included, with no button again', async () => {
    const message = 'The AI is cooling down. It recovers at 10:15.'
    mockAi.mockResolvedValue({ success: false, status: 429, error: message })
    await withMiss()

    await click(aiButton()!)

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(aiButton()).not.toBeInTheDocument()
  })

  it('shows the server message of a 502 and offers the button again', async () => {
    mockAi.mockResolvedValue({
      success: false,
      status: 502,
      error: 'AI is down.',
    })
    await withMiss()

    await click(aiButton()!)

    expect(await screen.findByText('AI is down.')).toBeInTheDocument()
    expect(aiButton()).toBeEnabled()
  })

  it('resets when the word changes and when the language changes', async () => {
    mockAi.mockResolvedValue({ success: true, data: { found: false } })
    mockLookup
      .mockResolvedValueOnce(aiMiss(true, true, 'zh-Hans'))
      .mockResolvedValueOnce(aiMiss(true, true, 'en'))
      .mockResolvedValueOnce(aiMiss(true, true, 'en'))
    renderPage()
    submit('zorb')
    await screen.findByText('No data found for "zorb"')
    await click(aiButton()!)
    await screen.findByText(/The AI has no definition/)

    await click(screen.getByRole('button', { name: 'EN' }))
    expect(screen.queryByText(/The AI has no definition/)).toBeNull()
    expect(aiButton()).toBeEnabled()

    await click(aiButton()!)
    await screen.findByText(/The AI has no definition/)
    await act(async () => submit('blorp'))

    expect(
      await screen.findByText('No data found for "blorp"')
    ).toBeInTheDocument()
    expect(screen.queryByText(/The AI has no definition/)).toBeNull()
    expect(aiButton()).toBeEnabled()
  })

  it.each([
    ['acknowledged', true],
    ['unacknowledged', false],
    ['unset', null],
    ['unavailable', undefined],
  ])(
    'shows and records the AI result while the separate notice read is pending, then handles %s',
    async (_, value) => {
      let resolve!: (response: ApiResponse<unknown>) => void
      mockPreferences
        .mockResolvedValueOnce(switchPreference(false))
        .mockReturnValueOnce(new Promise((done) => (resolve = done)))
      mockAi.mockResolvedValue(aiFound)
      await withMiss()
      expect(mockPreferences).toHaveBeenCalledTimes(1)

      await click(aiButton()!)

      expect(mockPreferences).toHaveBeenCalledTimes(2)
      expect(screen.getByText('n. 球')).toBeInTheDocument()
      expect(screen.getByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(notice()).not.toBeInTheDocument()
      expect(apiService.updatePreferences).not.toHaveBeenCalled()

      await act(async () =>
        resolve(
          value === undefined
            ? { success: false, status: 500 }
            : {
                success: true,
                data: {
                  aiWordFallbackNoticeAck: {
                    value,
                    effective: value ?? false,
                    editable: true,
                  },
                },
              }
        )
      )

      if (value === true) {
        expect(notice()).not.toBeInTheDocument()
        expect(apiService.updatePreferences).not.toHaveBeenCalled()
      } else {
        expect(notice()).toBeInTheDocument()
        expect(apiService.updatePreferences).toHaveBeenCalledTimes(1)
        expect(apiService.updatePreferences).toHaveBeenCalledWith({
          aiWordFallbackNoticeAck: true,
        })
      }
      expect(mockRecord).toHaveBeenCalledTimes(1)
    }
  )
})

describe('URL prefill and Home handoff', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('consumes a matching Home handoff before reading, strips the token, looks up once, and does not re-read on remount', async () => {
    let handoffDuringRead: string | null = 'not-checked'
    mockLookup.mockImplementation(async () => {
      handoffDuringRead = sessionStorage.getItem(LOOKUP_HANDOFF_KEY)
      return found(run)
    })
    const token = stashLookupHandoff('Run')
    mockSearchParams = new URLSearchParams(`word=Run&handoff=${token}`)

    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WordLookupPage />
      </QueryClientProvider>
    )

    expect(screen.getByLabelText('Enter English word')).toHaveValue('Run')
    expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
    expect(handoffDuringRead).toBeNull()
    expect(window.location.pathname + window.location.search).toBe(
      '/lookup?word=Run'
    )
    expect(mockLookup).toHaveBeenCalledTimes(1)
    expect(mockLookup).toHaveBeenCalledWith('run')
    expect(mockRecord).toHaveBeenCalledTimes(1)
    expect(mockRecord).toHaveBeenCalledWith('w-run')

    // Simulating reload or Back/Forward: handoff is gone, so no new requests.
    unmount()
    renderPage()
    expect(screen.getByLabelText('Enter English word')).toHaveValue('Run')
    await waitFor(() => expect(mockLookup).toHaveBeenCalledTimes(1))
    expect(mockRecord).toHaveBeenCalledTimes(1)
  })

  it('does not consume a leftover Home handoff when /lookup?word=... is opened directly after an interrupted navigation', () => {
    mockLookup.mockResolvedValue(found(run))
    stashLookupHandoff('Run')
    mockSearchParams = new URLSearchParams('word=Run')

    renderPage()

    expect(screen.getByLabelText('Enter English word')).toHaveValue('Run')
    expect(mockLookup).not.toHaveBeenCalled()
    expect(mockRecord).not.toHaveBeenCalled()
  })

  it('stays usable when reading sessionStorage throws on /lookup', async () => {
    mockLookup.mockResolvedValue(found(run))
    mockSearchParams = new URLSearchParams('word=run&handoff=blocked-tok')
    await withBlockedSessionStorage(async () => {
      renderPage()

      expect(screen.getByLabelText('Enter English word')).toHaveValue('run')
      expect(mockLookup).not.toHaveBeenCalled()
      expect(mockRecord).not.toHaveBeenCalled()

      fireEvent.submit(
        screen.getByLabelText('Enter English word').closest('form')!
      )
      expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
      expect(mockLookup).toHaveBeenCalledTimes(1)
    })
  })

  it('only prefills a bare /lookup?word=... until the user submits there', async () => {
    mockLookup.mockResolvedValue(found(run))
    mockSearchParams = new URLSearchParams('word=run')

    renderPage()

    expect(screen.getByLabelText('Enter English word')).toHaveValue('run')
    expect(mockLookup).not.toHaveBeenCalled()
    expect(mockRecord).not.toHaveBeenCalled()

    fireEvent.submit(
      screen.getByLabelText('Enter English word').closest('form')!
    )

    expect(await screen.findByTitle('Looked up 4 times')).toBeInTheDocument()
    expect(mockLookup).toHaveBeenCalledTimes(1)
    expect(mockRecord).toHaveBeenCalledTimes(1)
    expect(mockRecord).toHaveBeenCalledWith('w-run')
  })

  it('matches normal miss and quota error behaviour on a Home handoff', async () => {
    mockLookup.mockResolvedValueOnce({
      success: true,
      data: [{ Word: 'xyzzy', Status: 'not_found' }],
    })
    const missToken = stashLookupHandoff('xyzzy')
    mockSearchParams = new URLSearchParams(`word=xyzzy&handoff=${missToken}`)

    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WordLookupPage />
      </QueryClientProvider>
    )

    expect(
      await screen.findByText('No data found for "xyzzy"')
    ).toBeInTheDocument()
    expect(mockLookup).toHaveBeenCalledTimes(1)
    expect(mockRecord).not.toHaveBeenCalled()
    unmount()

    mockLookup.mockResolvedValueOnce({
      success: false,
      error: 'Daily lookup limit reached',
      code: 'lookup_quota_exceeded',
      upgrade: true,
    })
    const quotaToken = stashLookupHandoff('run')
    mockSearchParams = new URLSearchParams(`word=run&handoff=${quotaToken}`)

    renderPage()

    expect(
      await screen.findByText('Daily lookup limit reached')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
      'href',
      '/billing'
    )
    expect(mockLookup).toHaveBeenCalledTimes(2)
    expect(mockRecord).not.toHaveBeenCalled()
  })
})
