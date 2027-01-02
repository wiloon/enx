import { act, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SavedPagesPage from '../page'
import { LEGAL } from '@/lib/legal'
import { renderWithIntl } from '@/test-utils/intl'

let mockFetch: jest.SpiedFunction<typeof fetch>

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as Response
}

function respond(status: number, body: unknown) {
  mockFetch.mockResolvedValueOnce(makeResponse(status, body))
}

function deferredResponse() {
  let resolve!: (resp: Response) => void
  const promise = new Promise<Response>((res) => {
    resolve = res
  })
  return {
    promise,
    resolve: (status: number, body: unknown) =>
      resolve(makeResponse(status, body)),
  }
}

const supportHint = `If this keeps happening, contact ${LEGAL.contactEmail}.`

const pages = [
  {
    id: 'p2',
    url: 'https://wiloon.com/why-we-forget-what-we-read',
    title: 'Why We Forget What We Read',
    host: 'wiloon.com',
    createdAt: '2026-10-08T12:00:00Z',
  },
  {
    id: 'p1',
    url: 'https://example.com/untitled',
    title: '',
    host: 'example.com',
    createdAt: '2026-10-07T12:00:00Z',
  },
]

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  return {
    client,
    ...renderWithIntl(
      <QueryClientProvider client={client}>
        <SavedPagesPage />
      </QueryClientProvider>,
      'zh'
    ),
  }
}

beforeEach(() => {
  mockFetch = jest.spyOn(globalThis, 'fetch').mockReset()
})

afterEach(() => jest.restoreAllMocks())

it('uses the English Saved Links heading under a Chinese provider', async () => {
  respond(200, { success: true, pages: [] })
  renderPage()

  expect(
    screen.getByRole('heading', { name: 'Saved Links' })
  ).toBeInTheDocument()
  expect(
    screen.getByText(
      'Links you saved to read later. We keep the link and title, not the article.'
    )
  ).toBeInTheDocument()
  await screen.findByText('No saved links yet')
})

it('links each saved page to its address in a new tab, falling back to the URL without a title', async () => {
  respond(200, { success: true, pages })
  renderPage()

  const titled = await screen.findByRole('link', {
    name: /Why We Forget What We Read.*opens in a new tab/i,
  })
  expect(titled).toHaveAttribute('href', pages[0].url)
  expect(titled).toHaveAttribute('target', '_blank')
  expect(
    screen.getByRole('link', {
      name: /example\.com\/untitled.*opens in a new tab/i,
    })
  ).toHaveAttribute('href', pages[1].url)
})

it('formats the saved date in English with a Saved prefix and gives the delete button a tooltip', async () => {
  respond(200, { success: true, pages })
  renderPage()

  const titled = await screen.findByRole('link', {
    name: /Why We Forget What We Read/,
  })
  expect(titled).toHaveTextContent('wiloon.com · Saved Oct 8, 2026')

  const deleteButton = screen.getByRole('button', {
    name: 'Delete Why We Forget What We Read',
  })
  expect(deleteButton).toHaveAttribute(
    'title',
    'Delete Why We Forget What We Read'
  )
  expect(titled).not.toContainElement(deleteButton)
})

describe('removing a saved link', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  const deleteCalls = () =>
    mockFetch.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === 'DELETE'
    )

  const clickDelete = async (label: string) => {
    fireEvent.click(
      await screen.findByRole('button', { name: `Delete ${label}` })
    )
  }

  const refuseDelete = (deferred: ReturnType<typeof deferredResponse>) =>
    act(async () => {
      deferred.resolve(500, {
        success: false,
        message: 'could not delete the page',
      })
    })

  const deleteRefusedMessage = `Could not delete the link. ${supportHint}`

  it('hides the link at once and sends DELETE after 5 seconds', async () => {
    respond(200, { success: true, pages })
    respond(200, { success: true })
    renderPage()

    await clickDelete('Why We Forget What We Read')

    expect(
      screen.queryByRole('link', { name: /Why We Forget What We Read/ })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed Why We Forget What We Read'
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    await act(() => jest.advanceTimersByTimeAsync(4_999))
    expect(deleteCalls()).toHaveLength(0)

    await act(() => jest.advanceTimersByTimeAsync(1))
    expect(deleteCalls()).toHaveLength(1)
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/saved-pages/p2',
      expect.objectContaining({ method: 'DELETE' })
    )
    await waitFor(() =>
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    )
    expect(
      screen.queryByRole('link', { name: /Why We Forget What We Read/ })
    ).not.toBeInTheDocument()
  })

  it('restores the link in its old place on Undo and sends no DELETE', async () => {
    respond(200, { success: true, pages })
    renderPage()

    await clickDelete('Why We Forget What We Read')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await act(() => jest.advanceTimersByTimeAsync(10_000))

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(deleteCalls()).toHaveLength(0)
    expect(
      screen.getAllByRole('link').map((a) => a.getAttribute('href'))
    ).toEqual([pages[0].url, pages[1].url])
  })

  it('still shows the Undo notice when removing the only saved link', async () => {
    respond(200, { success: true, pages: [pages[0]] })
    renderPage()

    await clickDelete('Why We Forget What We Read')

    expect(screen.getByText('No saved links yet')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed Why We Forget What We Read'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(
      screen.getByRole('link', { name: /Why We Forget What We Read/ })
    ).toBeInTheDocument()
    expect(deleteCalls()).toHaveLength(0)
  })

  it.each([
    [500, 'could not delete the page', deleteRefusedMessage],
    [404, 'saved page not found', 'Saved link not found'],
    [
      404,
      'saved page not found in this folder',
      'saved page not found in this folder',
    ],
  ])(
    'restores the link and shows the delete error for HTTP %i with %s',
    async (status, message, expected) => {
      jest.spyOn(console, 'error').mockImplementation(() => {})
      respond(200, { success: true, pages })
      respond(status, { success: false, message })
      renderPage()

      await clickDelete('Why We Forget What We Read')
      await act(() => jest.advanceTimersByTimeAsync(5_000))

      expect(await screen.findByText(expected)).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: /Why We Forget What We Read/ })
      ).toBeInTheDocument()
    }
  )

  it('sends each delete once and keeps a newer offer when an older delete settles', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const firstDelete = deferredResponse()
    respond(200, { success: true, pages })
    mockFetch.mockReturnValueOnce(firstDelete.promise)
    respond(200, { success: true })
    const { unmount } = renderPage()

    await clickDelete('Why We Forget What We Read')
    expect(deleteCalls()).toHaveLength(0)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed Why We Forget What We Read'
    )

    // Removing the second link while the first Undo offer is still open sends
    // the first DELETE once and replaces the offer with the second link.
    await clickDelete('https://example.com/untitled')
    expect(deleteCalls().map(([url]) => url)).toEqual(['/api/saved-pages/p2'])
    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed https://example.com/untitled'
    )

    // Refusing the first DELETE restores only the first link and leaves the
    // second offer open.
    await refuseDelete(firstDelete)
    expect(await screen.findByText(deleteRefusedMessage)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Why We Forget What We Read/ })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /example\.com\/untitled/ })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed https://example.com/untitled'
    )
    expect(deleteCalls()).toHaveLength(1)

    // Unmounting sends only the second link once.
    unmount()
    await waitFor(() =>
      expect(deleteCalls().map(([url]) => url)).toEqual([
        '/api/saved-pages/p2',
        '/api/saved-pages/p1',
      ])
    )
  })

  const remountWithPendingDelete = async (
    nextList: Promise<Response> | null = null
  ) => {
    const pendingDelete = deferredResponse()
    respond(200, { success: true, pages })
    mockFetch.mockReturnValueOnce(pendingDelete.promise)
    if (nextList) {
      mockFetch.mockReturnValueOnce(nextList)
    } else {
      respond(200, { success: true, pages })
    }
    const { client, unmount } = renderPage()

    await clickDelete('Why We Forget What We Read')
    unmount()
    await waitFor(() =>
      expect(deleteCalls().map(([url]) => url)).toEqual(['/api/saved-pages/p2'])
    )

    renderPage(client)
    expect(
      await screen.findByRole('link', { name: /example\.com\/untitled/ })
    ).toBeInTheDocument()
    return pendingDelete
  }

  it('keeps an unresolved delete hidden across remounts and restores it on refusal', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const pendingDelete = await remountWithPendingDelete()
    expect(
      screen.queryByRole('link', { name: /Why We Forget What We Read/ })
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(deleteCalls()).toHaveLength(1)

    await refuseDelete(pendingDelete)
    expect(await screen.findByText(deleteRefusedMessage)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Why We Forget What We Read/ })
    ).toBeInTheDocument()
  })

  it('keeps a deleted link gone when an earlier list request resolves after DELETE succeeds', async () => {
    const staleList = deferredResponse()
    const pendingDelete = await remountWithPendingDelete(staleList.promise)
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3))

    await act(async () => {
      pendingDelete.resolve(200, { success: true })
      await jest.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      staleList.resolve(200, { success: true, pages })
      await jest.advanceTimersByTimeAsync(0)
    })

    expect(
      screen.getByRole('link', { name: /example\.com\/untitled/ })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /Why We Forget What We Read/ })
    ).not.toBeInTheDocument()
  })
})

it('explains how to save a link when there are none', async () => {
  respond(200, { success: true, pages: [] })
  renderPage()
  expect(await screen.findByText('No saved links yet')).toBeInTheDocument()
  // One hint only: the page subtitle no longer repeats the instructions.
  expect(screen.getAllByText(/Save this link/)).toHaveLength(1)
  expect(screen.queryByText(/Save this page/i)).not.toBeInTheDocument()
})

it('shows the saved-links list error and retains the support hint', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  respond(500, { success: false, message: 'could not load saved pages' })
  renderPage()

  expect(
    await screen.findByText(`Could not load saved links. ${supportHint}`)
  ).toBeInTheDocument()
})

it('shows the saved-links fallback when the list response has no data', async () => {
  respond(200, null)
  renderPage()

  expect(
    await screen.findByText('Failed to load saved links')
  ).toBeInTheDocument()
})
