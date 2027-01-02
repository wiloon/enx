import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import WordListPage from '../page'
import { apiService } from '@/services/api'
import type { WordListEntry } from '@/types'

jest.mock('@/services/api', () => ({
  apiService: {
    listMyWords: jest.fn(),
    removeMyWord: jest.fn(),
    setWordKnown: jest.fn(),
  },
}))

const mockList = apiService.listMyWords as jest.Mock
const mockSetKnown = apiService.setWordKnown as jest.Mock

function entry(over: Partial<WordListEntry>): WordListEntry {
  return {
    english: 'ephemeral',
    chinese: 'adj. 短暂的',
    pronunciation: "i'femərəl",
    queryCount: 1,
    known: false,
    firstLookedUpAt: '2026-10-01T09:00:00Z',
    lastLookedUpAt: '2026-10-01T09:00:00Z',
    ...over,
  }
}

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <WordListPage />
      </QueryClientProvider>
    ),
  }
}

beforeEach(() => jest.clearAllMocks())

// The word of each row, top to bottom.
const listed = () =>
  within(screen.getByRole('list'))
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.font-medium')?.textContent)

const row = (english: string) =>
  within(screen.getByRole('list'))
    .getAllByRole('listitem')
    .find((li) => li.querySelector('.font-medium')?.textContent === english)!

// The row's "⋯" menu, opened from the keyboard the way Radix expects.
async function chooseAction(english: string, action: string) {
  const trigger = await screen.findByRole('button', {
    name: `More actions for ${english}`,
  })
  fireEvent.keyDown(trigger, { key: 'Enter' })
  const item = await screen.findByRole('menuitem', { name: action })
  // Async act: the item's handler awaits the server before it updates state.
  await act(async () => {
    fireEvent.click(item)
  })
}

it('lists each word with its definition, lookup count and known badge', async () => {
  mockList.mockResolvedValue({
    success: true,
    data: {
      total: 2,
      words: [
        entry({ english: 'ephemeral', queryCount: 3 }),
        entry({
          english: 'meticulous',
          chinese: 'adj. 一丝不苟的',
          queryCount: 1,
          known: true,
        }),
      ],
    },
  })

  renderPage()

  expect(await screen.findByText('ephemeral')).toBeInTheDocument()
  expect(screen.getByTitle('Looked up 3 times')).toHaveTextContent('3')
  expect(screen.getByTitle('Looked up 1 time')).toHaveTextContent('1')
  expect(screen.getByText('adj. 一丝不苟的')).toBeInTheDocument()
  const items = within(screen.getByRole('list')).getAllByRole('listitem')
  expect(within(items[0]).queryByText('Known')).not.toBeInTheDocument()
  expect(within(items[1]).getByText('Known')).toBeInTheDocument()
  expect(screen.getByText('2 words')).toBeInTheDocument()
  expect(mockList).toHaveBeenCalledWith({
    status: 'all',
    sort: 'recent',
    q: undefined,
    limit: 50,
    offset: 0,
  })
})

it('refetches with the chosen filter', async () => {
  mockList.mockResolvedValue({ success: true, data: { total: 0, words: [] } })
  renderPage()
  await screen.findByText('0 words')

  fireEvent.click(screen.getByRole('button', { name: 'Known' }))

  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'known', offset: 0 })
    )
  )
  expect(screen.getByRole('button', { name: 'Known' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(
    await screen.findByText('No words marked as known yet.')
  ).toBeInTheDocument()
})

it('sorts by lookup count on request', async () => {
  mockList.mockResolvedValue({ success: true, data: { total: 0, words: [] } })
  renderPage()
  await screen.findByText('0 words')

  fireEvent.click(screen.getByRole('button', { name: 'Most looked up' }))

  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'lookups', offset: 0 })
    )
  )
  expect(
    screen.getByRole('button', { name: 'Most looked up' })
  ).toHaveAttribute('aria-pressed', 'true')
})

it('says when a word was last looked up, with both dates on hover', async () => {
  jest.useFakeTimers({ now: new Date('2026-10-15T12:00:00Z') })
  try {
    mockList.mockResolvedValue({
      success: true,
      data: {
        total: 1,
        words: [
          entry({
            firstLookedUpAt: '2026-10-01T12:00:00Z',
            lastLookedUpAt: '2026-10-12T12:00:00Z',
          }),
        ],
      },
    })
    renderPage()

    const label = await screen.findByText('3 days ago')
    expect(label).toHaveAttribute(
      'title',
      expect.stringMatching(
        /^Last looked up Oct 12, 2026, .+\nFirst looked up Oct 1, 2026$/
      )
    )
  } finally {
    jest.useRealTimers()
  }
})

it('shows the whole definition when a word is opened', async () => {
  mockList.mockResolvedValue({
    success: true,
    data: { total: 1, words: [entry({ english: 'ephemeral' })] },
  })
  renderPage()

  const word = await screen.findByRole('button', { name: /^ephemeral/ })
  expect(word).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(word)
  expect(word).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(word)
  expect(word).toHaveAttribute('aria-expanded', 'false')
})

// ADR-137: in English a row's definition is the first sense, not the Chinese.
it('shows an English row’s part of speech and gloss as one clamped paragraph', async () => {
  mockList.mockResolvedValue({
    success: true,
    data: {
      total: 2,
      explanationLanguage: 'en',
      words: [
        entry({
          english: 'went',
          chinese: '',
          pronunciation: 'wɛnt',
          sense: { pos: 'verb', gloss: 'To move.' },
        }),
        entry({
          english: 'zzxqv',
          chinese: '',
          pronunciation: '',
          sense: null,
        }),
      ],
    },
  })

  renderPage()
  await screen.findByText('went')

  const toggle = within(row('went')).getByRole('button', { name: /^went/ })
  expect(toggle).toHaveTextContent('/wɛnt/')
  const definition = within(row('went')).getByText(/To move\./)
  expect(definition).toHaveTextContent(/^verb To move\.$/)
  expect(definition).toHaveClass('line-clamp-2')
  fireEvent.click(toggle)
  expect(definition).not.toHaveClass('line-clamp-2')
  // A word with no definition in this language: the word alone, no error.
  expect(
    within(row('zzxqv')).getByRole('button', { name: /^zzxqv/ }).textContent
  ).toBe('zzxqv')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('searches once the user stops typing', async () => {
  mockList.mockResolvedValue({ success: true, data: { total: 0, words: [] } })
  renderPage()
  await screen.findByText('0 words')

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search words' }), {
    target: { value: ' eph ' },
  })

  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: 'eph' })
    )
  )
  expect(
    await screen.findByText('No words start with "eph".')
  ).toBeInTheDocument()
})

it('loads the next page from where the loaded words end', async () => {
  const first = Array.from({ length: 50 }, (_, i) =>
    entry({ english: `w${i}` })
  )
  mockList
    .mockResolvedValueOnce({ success: true, data: { total: 51, words: first } })
    .mockResolvedValueOnce({
      success: true,
      data: { total: 51, words: [entry({ english: 'last' })] },
    })

  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))

  expect(await screen.findByText('last')).toBeInTheDocument()
  expect(mockList).toHaveBeenLastCalledWith(
    expect.objectContaining({ offset: 50 })
  )
  expect(
    screen.queryByRole('button', { name: 'Load more' })
  ).not.toBeInTheDocument()
})

it('points a new user at the extension when the list is empty', async () => {
  mockList.mockResolvedValue({ success: true, data: { total: 0, words: [] } })
  renderPage()
  expect(
    await screen.findByText(/Turn on Catglish on an English page/)
  ).toBeInTheDocument()
})

it('shows the error when the list cannot be loaded', async () => {
  mockList.mockResolvedValue({
    success: false,
    error: 'could not load your word list',
  })
  renderPage()
  expect(
    await screen.findByText('could not load your word list')
  ).toBeInTheDocument()
})

describe('removing a word', () => {
  const mockRemove = apiService.removeMyWord as jest.Mock

  beforeEach(() => {
    jest.useFakeTimers()
    mockList.mockResolvedValue({
      success: true,
      data: {
        total: 2,
        words: [
          entry({ english: 'ephemeral' }),
          entry({ english: 'meticulous' }),
        ],
      },
    })
    mockRemove.mockResolvedValue({ success: true, data: { success: true } })
  })

  afterEach(() => jest.useRealTimers())

  const clickRemove = (english: string) => chooseAction(english, 'Remove')

  it('hides the word at once and offers to undo', async () => {
    renderPage()
    await clickRemove('ephemeral')

    expect(listed()).toEqual(['meticulous'])
    expect(screen.getByRole('status')).toHaveTextContent('Removed ephemeral')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    expect(screen.getByText('1 word')).toBeInTheDocument()
    expect(mockRemove).not.toHaveBeenCalled()
  })

  it('puts the word back on Undo and never removes it', async () => {
    renderPage()
    await clickRemove('ephemeral')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await act(() => jest.advanceTimersByTimeAsync(10_000))

    expect(listed()).toEqual(['ephemeral', 'meticulous'])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(mockRemove).not.toHaveBeenCalled()
  })

  it('removes the word for good once the undo offer runs out', async () => {
    renderPage()
    await clickRemove('ephemeral')

    await act(() => jest.advanceTimersByTimeAsync(4_999))
    expect(mockRemove).not.toHaveBeenCalled()
    await act(() => jest.advanceTimersByTimeAsync(1))

    expect(mockRemove).toHaveBeenCalledTimes(1)
    expect(mockRemove).toHaveBeenCalledWith('ephemeral')
    await waitFor(() =>
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    )
    expect(listed()).toEqual(['meticulous'])
    expect(screen.getByText('1 word')).toBeInTheDocument()
  })

  it('puts the word back and says so when the server will not remove it', async () => {
    mockRemove.mockResolvedValue({
      success: false,
      error: 'could not remove the word',
    })
    renderPage()
    await clickRemove('ephemeral')

    await act(() => jest.advanceTimersByTimeAsync(5_000))

    expect(
      await screen.findByText('could not remove the word')
    ).toBeInTheDocument()
    expect(listed()).toEqual(['ephemeral', 'meticulous'])
    expect(screen.getByText('2 words')).toBeInTheDocument()
  })

  it('removes the first word straight away when a second one is removed', async () => {
    renderPage()
    await clickRemove('ephemeral')
    await clickRemove('meticulous')

    expect(mockRemove).toHaveBeenCalledWith('ephemeral')
    expect(screen.getByRole('status')).toHaveTextContent('Removed meticulous')
    await waitFor(() =>
      expect(screen.queryByRole('list')).not.toBeInTheDocument()
    )
    expect(screen.getByText('0 words')).toBeInTheDocument()
  })

  it('still removes the word when the user leaves the page before it is sent', async () => {
    const { unmount } = renderPage()
    await clickRemove('ephemeral')

    unmount()

    expect(mockRemove).toHaveBeenCalledWith('ephemeral')
  })

  const holdNext = <T,>(mock: jest.Mock) => {
    let resolve!: (value: T) => void
    mock.mockImplementationOnce(
      () =>
        new Promise<T>((res) => {
          resolve = res
        })
    )
    return (value: T) =>
      act(async () => {
        resolve(value)
        await jest.advanceTimersByTimeAsync(0)
      })
  }

  const holdNextRemove = () =>
    holdNext<{ success: boolean; error?: string }>(mockRemove)

  it('sends each delete once and keeps a newer offer when an older delete settles', async () => {
    const finishFirst = holdNextRemove()
    const { unmount } = renderPage()
    await clickRemove('ephemeral')
    expect(mockRemove).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Removed ephemeral')

    // Removing a second word while the first Undo offer is still open sends
    // the first DELETE once and replaces the offer with the second word.
    await clickRemove('meticulous')
    expect(mockRemove).toHaveBeenCalledTimes(1)
    expect(mockRemove).toHaveBeenCalledWith('ephemeral')
    expect(screen.getByRole('status')).toHaveTextContent('Removed meticulous')

    // A refusal on the older DELETE restores only that word and leaves the
    // newer offer open.
    await finishFirst({ success: false, error: 'could not remove the word' })
    expect(screen.getByText('could not remove the word')).toBeInTheDocument()
    expect(listed()).toEqual(['ephemeral'])
    expect(screen.getByRole('status')).toHaveTextContent('Removed meticulous')
    expect(mockRemove).toHaveBeenCalledTimes(1)

    // Leaving the page sends only the second word once.
    unmount()
    expect(mockRemove).toHaveBeenCalledTimes(2)
    expect(mockRemove).toHaveBeenNthCalledWith(2, 'meticulous')
  })

  it('keeps an unresolved delete hidden across remounts and restores it on refusal', async () => {
    const finishRemove = holdNextRemove()
    const { client, unmount } = renderPage()
    await clickRemove('ephemeral')

    unmount()
    expect(mockRemove).toHaveBeenCalledTimes(1)
    expect(mockRemove).toHaveBeenCalledWith('ephemeral')

    renderPage(client)
    expect(await screen.findByText('meticulous')).toBeInTheDocument()
    expect(listed()).toEqual(['meticulous'])
    expect(screen.getByText('1 word')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(mockRemove).toHaveBeenCalledTimes(1)

    await finishRemove({ success: false, error: 'could not remove the word' })
    expect(
      await screen.findByText('could not remove the word')
    ).toBeInTheDocument()
    expect(listed()).toEqual(['ephemeral', 'meticulous'])
    expect(screen.getByText('2 words')).toBeInTheDocument()
  })

  it('shows and lets the user remove a word again when a later fetch returns it', async () => {
    const { client } = renderPage()
    await clickRemove('ephemeral')
    await act(() => jest.advanceTimersByTimeAsync(5_000))
    await waitFor(() => expect(listed()).toEqual(['meticulous']))

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['word-list'] })
    })
    await waitFor(() => expect(listed()).toEqual(['ephemeral', 'meticulous']))

    await clickRemove('ephemeral')
    expect(listed()).toEqual(['meticulous'])
    expect(screen.getByRole('status')).toHaveTextContent('Removed ephemeral')
    await act(() => jest.advanceTimersByTimeAsync(5_000))
    expect(mockRemove).toHaveBeenCalledTimes(2)
  })

  it('keeps a deleted word gone when an earlier list request resolves after DELETE succeeds', async () => {
    const finishRemove = holdNextRemove()
    const { client, unmount } = renderPage()
    await clickRemove('ephemeral')

    unmount()
    expect(mockRemove).toHaveBeenCalledTimes(1)

    const finishStaleList = holdNext<unknown>(mockList)
    renderPage(client)
    expect(await screen.findByText('meticulous')).toBeInTheDocument()
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2))

    await finishRemove({ success: true })
    await finishStaleList({
      success: true,
      data: {
        total: 2,
        words: [
          entry({ english: 'ephemeral' }),
          entry({ english: 'meticulous' }),
        ],
      },
    })

    expect(listed()).toEqual(['meticulous'])
    expect(screen.getByText('1 word')).toBeInTheDocument()
  })

  it('shows the mark-as-known error when it settles after an older delete fails', async () => {
    const finishRemove = holdNextRemove()
    const finishMark = holdNext<{ success: boolean; error?: string }>(
      mockSetKnown
    )
    renderPage()

    await clickRemove('ephemeral')
    await act(() => jest.advanceTimersByTimeAsync(5_000))
    await chooseAction('meticulous', 'Mark as known')

    await finishRemove({ success: false, error: 'could not remove the word' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'could not remove the word'
    )

    await finishMark({ success: false, error: 'Failed to mark word' })
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to mark word')
  })

  it('loads an uncached filter view opened while a DELETE is pending after the delete succeeds', async () => {
    const finishRemove = holdNextRemove()
    renderPage()

    await clickRemove('ephemeral')
    await act(() => jest.advanceTimersByTimeAsync(5_000))
    expect(mockRemove).toHaveBeenCalledTimes(1)

    const finishStaleLearning = holdNext<unknown>(mockList)
    fireEvent.click(screen.getByRole('button', { name: 'Learning' }))
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'learning' })
      )
    )

    mockList.mockResolvedValue({
      success: true,
      data: { total: 1, words: [entry({ english: 'meticulous' })] },
    })

    await finishRemove({ success: true })
    await finishStaleLearning({
      success: true,
      data: {
        total: 2,
        words: [
          entry({ english: 'ephemeral' }),
          entry({ english: 'meticulous' }),
        ],
      },
    })

    await waitFor(() => expect(listed()).toEqual(['meticulous']))
    expect(screen.getByText('1 word')).toBeInTheDocument()
  })
})

describe('marking a word known', () => {
  const words = [
    entry({ english: 'ephemeral', queryCount: 2 }),
    entry({ english: 'meticulous', queryCount: 4 }),
  ]

  beforeEach(() => {
    mockList.mockResolvedValue({ success: true, data: { total: 2, words } })
  })

  it('badges the word known and leaves it where it was', async () => {
    mockSetKnown.mockResolvedValue({
      success: true,
      data: { English: 'ephemeral', Known: true, LoadCount: 2 },
    })
    renderPage()

    await chooseAction('ephemeral', 'Mark as known')

    expect(mockSetKnown).toHaveBeenCalledWith('ephemeral', true)
    await waitFor(() =>
      expect(within(row('ephemeral')).getByText('Known')).toBeInTheDocument()
    )
    expect(listed()).toEqual(['ephemeral', 'meticulous'])
  })

  it('offers to mark a known word as learning again', async () => {
    mockList.mockResolvedValue({
      success: true,
      data: { total: 1, words: [entry({ english: 'ephemeral', known: true })] },
    })
    mockSetKnown.mockResolvedValue({
      success: true,
      data: { English: 'ephemeral', Known: false, LoadCount: 1 },
    })
    renderPage()

    await chooseAction('ephemeral', 'Mark as learning')

    expect(mockSetKnown).toHaveBeenCalledWith('ephemeral', false)

    await waitFor(() =>
      expect(
        within(row('ephemeral')).queryByText('Known')
      ).not.toBeInTheDocument()
    )
  })

  it('takes the word out of the Learning view once it is known', async () => {
    mockSetKnown.mockResolvedValue({
      success: true,
      data: { English: 'ephemeral', Known: true, LoadCount: 2 },
    })
    renderPage()
    await screen.findByText('2 words')
    fireEvent.click(screen.getByRole('button', { name: 'Learning' }))
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'learning' })
      )
    )

    await chooseAction('ephemeral', 'Mark as known')

    await waitFor(() => expect(listed()).toEqual(['meticulous']))
    expect(screen.getByText('1 word')).toBeInTheDocument()
  })

  it('says so and changes nothing when the server will not mark it', async () => {
    mockSetKnown.mockResolvedValue({
      success: false,
      error: 'Failed to mark word',
    })
    renderPage()

    await chooseAction('ephemeral', 'Mark as known')

    expect(await screen.findByText('Failed to mark word')).toBeInTheDocument()
    expect(
      within(row('ephemeral')).queryByText('Known')
    ).not.toBeInTheDocument()
  })
})
