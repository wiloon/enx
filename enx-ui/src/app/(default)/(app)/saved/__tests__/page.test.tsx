import { screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SavedPagesPage from '../page'
import { LEGAL } from '@/lib/legal'
import { renderWithIntl } from '@/test-utils/intl'

let mockFetch: jest.SpiedFunction<typeof fetch>

function respond(status: number, body: unknown) {
  mockFetch.mockResolvedValueOnce({
    ok: status < 400,
    status,
    json: async () => body,
  } as Response)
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return renderWithIntl(
    <QueryClientProvider client={client}>
      <SavedPagesPage />
    </QueryClientProvider>,
    'zh'
  )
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
    name: /Why We Forget What We Read/,
  })
  expect(titled).toHaveAttribute('href', pages[0].url)
  expect(titled).toHaveAttribute('target', '_blank')
  expect(
    screen.getByRole('link', { name: /example\.com\/untitled/ })
  ).toHaveAttribute('href', pages[1].url)
})

it('removes a page from the list once it is deleted', async () => {
  respond(200, { success: true, pages })
  respond(200, { success: true })
  renderPage()

  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Delete Why We Forget What We Read',
    })
  )

  await waitFor(() =>
    expect(
      screen.queryByRole('link', { name: /Why We Forget What We Read/ })
    ).not.toBeInTheDocument()
  )
  expect(mockFetch).toHaveBeenLastCalledWith(
    '/api/saved-pages/p2',
    expect.objectContaining({ method: 'DELETE' })
  )
})

it.each([
  [
    500,
    'could not delete the page',
    `Could not delete the link. ${supportHint}`,
  ],
  [404, 'saved page not found', 'Saved link not found'],
  [
    404,
    'saved page not found in this folder',
    'saved page not found in this folder',
  ],
])(
  'keeps the link and shows the delete error for HTTP %i with %s',
  async (status, message, expected) => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    respond(200, { success: true, pages })
    respond(status, { success: false, message })
    renderPage()

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Delete Why We Forget What We Read',
      })
    )

    expect(await screen.findByText(expected)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Why We Forget What We Read/ })
    ).toBeInTheDocument()
  }
)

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
