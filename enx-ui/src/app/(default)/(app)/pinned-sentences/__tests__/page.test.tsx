import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import PinnedSentencesPage from '../page'
import { apiService } from '@/services/api'
import { book, pins } from '@/test/pinnedSentences'
import { createDeferred } from '@/test/pronunciationTestHelpers'

let mockSubject: string | null
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ subject: mockSubject }),
}))

const endpoint = '/api/pinned-sentences'
const [first, second, single] = pins
const bearerForA = expect.objectContaining({
  Authorization: 'Bearer token-for-A',
})
const findRemove = () =>
  screen.findByRole('button', { name: 'Remove pinned sentence' })
const fetchApi = jest.mocked(global.fetch)
const response = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () =>
      JSON.parse(body === undefined ? '' : JSON.stringify(body)),
  }) as Response

beforeEach(() => {
  mockSubject = 'A'
  fetchApi.mockReset()
  apiService.setTokenGetter(async () => `token-for-${mockSubject}`)
})

afterEach(() => apiService.setTokenGetter(undefined))

function renderLibrary() {
  const client = new QueryClient()
  const { rerender } = render(<PinnedSentencesPage />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  return (subject: string | null) => {
    mockSubject = subject
    rerender(<PinnedSentencesPage />)
  }
}

it.each([
  [200, { pins: [] }, 'No pinned sentences yet.'],
  [
    403,
    { code: 'disabled' },
    'Pinned sentences are unavailable on this deployment.',
  ],
  [500, { code: 'internal-error' }, 'Could not load pinned sentences.'],
])(
  'shows a distinct library state for status %i',
  async (status, body, message) => {
    fetchApi.mockResolvedValue(response(body, status))
    renderLibrary()
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(fetchApi).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        headers: bearerForA,
      })
    )
  }
)

it.each([
  ['returns no token', async (): Promise<null> => null],
  [
    'rejects',
    async (): Promise<never> => {
      throw new Error('Clerk token request failed')
    },
  ],
] as const)(
  'shows a list error without dispatching or logging when getToken %s',
  async (_, getToken) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    apiService.setTokenGetter(getToken)
    fetchApi.mockResolvedValue(response({ code: 'unauthorized' }, 401))

    try {
      renderLibrary()
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not load pinned sentences.'
      )
      expect(fetchApi).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  }
)

it('groups chapters by book key and links each sentence to its source', async () => {
  fetchApi.mockResolvedValue(response({ pins: [first, single, second] }))
  renderLibrary()
  const chapters = within(await screen.findByRole('region', { name: book }))
  const singlePage = within(
    screen.getByRole('region', { name: single.bookKey })
  )
  for (const pin of [first, second, single]) {
    const group = pin === single ? singlePage : chapters
    expect(
      group.getByRole('link', { name: pin.anchor.sentence })
    ).toHaveAttribute('href', pin.anchor.sourceUrl)
  }
  expect(chapters.getAllByRole('listitem')).toHaveLength(2)
  expect(singlePage.getAllByRole('listitem')).toHaveLength(1)
})

it('keeps a failed removal retryable and removes the row on an empty 204', async () => {
  fetchApi
    .mockResolvedValueOnce(response({ pins: [first] }))
    .mockResolvedValueOnce(response({ code: 'internal-error' }, 500))
    .mockResolvedValueOnce(response(undefined, 204))
  renderLibrary()

  const remove = await findRemove()
  fireEvent.click(remove)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not remove the pin. Try again.'
  )
  expect(
    screen.getByRole('link', { name: first.anchor.sentence })
  ).toBeInTheDocument()
  expect(remove).toBeEnabled()

  fireEvent.click(remove)
  expect(
    await screen.findByText('No pinned sentences yet.')
  ).toBeInTheDocument()
  expect(fetchApi).toHaveBeenLastCalledWith(
    `${endpoint}/${first.id}`,
    expect.objectContaining({
      method: 'DELETE',
      headers: bearerForA,
    })
  )
})

it.each(['B', null])(
  'drops a removal waiting for its token when the subject becomes %s',
  async (nextSubject) => {
    const token = createDeferred<string>()
    fetchApi.mockResolvedValue(response({ pins: [first] }))
    const switchAccount = renderLibrary()
    const remove = await findRemove()
    const getToken = jest.fn(async () =>
      mockSubject === 'A' ? token.promise : 'token-for-B'
    )
    apiService.setTokenGetter(getToken)
    fireEvent.click(remove)
    expect(getToken).toHaveBeenCalledTimes(1)

    fetchApi.mockResolvedValue(response({ pins: [second] }))
    switchAccount(nextSubject)
    if (nextSubject) await screen.findByText(second.anchor.sentence)
    expect(screen.queryByText(first.anchor.sentence)).not.toBeInTheDocument()

    await act(async () => token.resolve('token-from-changed-session'))
    expect(
      fetchApi.mock.calls.map(([, request]) => request?.method)
    ).not.toContain('DELETE')
  }
)

it('discards a late list response after an account switch', async () => {
  const oldList = createDeferred<Response>()
  fetchApi
    .mockReturnValueOnce(oldList.promise)
    .mockResolvedValueOnce(response({ pins: [second] }))
  const switchAccount = renderLibrary()
  await waitFor(() => expect(fetchApi).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('status')).toHaveTextContent(
    'Loading pinned sentences…'
  )
  switchAccount('B')
  await screen.findByText(second.anchor.sentence)

  await act(async () => oldList.resolve(response({ pins: [first] })))
  expect(screen.queryByText(first.anchor.sentence)).not.toBeInTheDocument()
  expect(screen.getByText(second.anchor.sentence)).toBeInTheDocument()
  expect(fetchApi.mock.calls[0][1]?.signal?.aborted).toBe(true)
})

it.each([204, 500])(
  'ignores late removal status %i after the account changes',
  async (status) => {
    const oldRemoval = createDeferred<Response>()
    fetchApi
      .mockResolvedValueOnce(response({ pins: [first] }))
      .mockReturnValueOnce(oldRemoval.promise)
      .mockResolvedValueOnce(response({ pins: [second] }))
      .mockResolvedValueOnce(response({ pins: [first] }))
    const switchAccount = renderLibrary()
    fireEvent.click(await findRemove())
    await waitFor(() => expect(fetchApi).toHaveBeenCalledTimes(2))

    switchAccount('B')
    await screen.findByText(second.anchor.sentence)
    switchAccount('A')
    await screen.findByText(first.anchor.sentence)

    await act(async () => oldRemoval.resolve(response(undefined, status)))
    expect(screen.getByText(first.anchor.sentence)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(fetchApi.mock.calls[1][1]?.signal?.aborted).toBe(true)
  }
)

it.each(['list', 'remove'])(
  'keeps private data in a %s failure out of console telemetry',
  async (operation) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    const privateError = new Error(
      first.anchor.sentence + ' ' + first.anchor.sourceUrl
    )
    if (operation === 'list') {
      const malformed = response(null)
      jest.spyOn(malformed, 'json').mockRejectedValue(privateError)
      fetchApi.mockResolvedValue(malformed)
    } else {
      fetchApi
        .mockResolvedValueOnce(response({ pins: [first] }))
        .mockRejectedValueOnce(privateError)
    }

    try {
      renderLibrary()
      if (operation === 'remove') {
        fireEvent.click(await findRemove())
      }
      expect(await screen.findByRole('alert')).toHaveTextContent(/^Could not /)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  }
)
