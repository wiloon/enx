import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ReadingPositionsPage from '../page'
import { apiService } from '@/services/api'
import { createDeferred } from '@/test/pronunciationTestHelpers'

let mockSubject: string | null
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ subject: mockSubject }),
}))

const first = {
  bookKey: 'https://books.example/book-one',
  anchor: {
    sentence: 'The lights came on.',
    sourceUrl: 'https://books.example/book-one/chapter-7',
    occurredAt: 1736820800000,
  },
}
const second = {
  bookKey: 'https://books.example/book-two',
  anchor: {
    sentence: 'The train pulled in.',
    sourceUrl: 'https://books.example/book-two/chapter-2',
    occurredAt: 1736820900000,
  },
}

const fetchList = jest.mocked(global.fetch)
const response = (body: unknown, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
})

beforeEach(() => {
  mockSubject = 'A'
  fetchList.mockReset()
  apiService.setTokenGetter(async () => `token-for-${mockSubject}`)
})

afterEach(() => apiService.setTokenGetter(undefined))

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(<ReadingPositionsPage />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
}

it('displays authenticated server rows in response order with their chapter URLs', async () => {
  fetchList.mockResolvedValue(
    response({ positions: [first, second] }) as Response
  )
  renderPage()
  await screen.findByText('The lights came on.')

  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(
    [
      'The lights came on.https://books.example/book-one/chapter-7',
      'The train pulled in.https://books.example/book-two/chapter-2',
    ]
  )
  expect(fetchList).toHaveBeenCalledWith(
    '/api/reading-positions',
    expect.objectContaining({
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer token-for-A' }),
    })
  )
})

it('shows loading while the list request is pending', () => {
  fetchList.mockReturnValue(createDeferred<Response>().promise)
  renderPage()
  expect(screen.getByRole('status')).toHaveTextContent(
    'Loading reading positions'
  )
})

it('explains an empty list', async () => {
  fetchList.mockResolvedValue(response({ positions: [] }) as Response)
  renderPage()
  expect(
    await screen.findByText('No reading positions yet.')
  ).toBeInTheDocument()
})

it.each([
  [
    503,
    'feature_disabled',
    'Reading positions are unavailable on this deployment.',
  ],
  [500, 'reading_positions_unavailable', 'Could not load reading positions.'],
])('handles status %i with code %s', async (status, code, message) => {
  fetchList.mockResolvedValue(response({ code }, status) as Response)
  renderPage()
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
})

it('keeps anchor excerpts in malformed responses out of error logging', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  fetchList.mockResolvedValue({
    ...response(null),
    json: async () => {
      throw new SyntaxError(
        `Invalid JSON: ${first.anchor.sentence} ${first.anchor.sourceUrl}`
      )
    },
  } as Response)
  try {
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load reading positions.'
    )
    expect(log).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

it('makes no list request without an active subject', async () => {
  mockSubject = null
  renderPage()
  await act(async () => {})
  expect(fetchList).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading')).not.toBeInTheDocument()
})

it.each([
  ['switching accounts', 'B', 2],
  ['signing out', null, 1],
] as const)('clears visible rows when %s', async (_change, subject, calls) => {
  fetchList
    .mockResolvedValueOnce(response({ positions: [first] }) as Response)
    .mockReturnValue(createDeferred<Response>().promise)
  const { rerender } = renderPage()
  await screen.findByText(first.anchor.sentence)

  mockSubject = subject
  rerender(<ReadingPositionsPage />)
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(calls))
})

it('discards a late response for A while B loads', async () => {
  const pendingA = createDeferred<Response>()
  const pendingB = createDeferred<Response>()
  fetchList
    .mockReturnValueOnce(pendingA.promise)
    .mockReturnValueOnce(pendingB.promise)
  const { rerender } = renderPage()
  await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(1))

  mockSubject = 'B'
  rerender(<ReadingPositionsPage />)
  await waitFor(() => expect(fetchList).toHaveBeenCalledTimes(2))
  expect(fetchList.mock.calls[1][1]?.headers).toMatchObject({
    Authorization: 'Bearer token-for-B',
  })

  await act(async () =>
    pendingA.resolve(response({ positions: [first] }) as Response)
  )
  expect(screen.queryByText(first.anchor.sentence)).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(
    'Loading reading positions'
  )

  pendingB.resolve(response({ positions: [second] }) as Response)
  expect(await screen.findByText(second.anchor.sentence)).toBeInTheDocument()
})
