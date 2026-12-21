import { render, screen, waitFor } from '@testing-library/react'
import SampleArticlePage from '../page'
import { setRuntimeEnv } from '@/test/runtimeEnv'

const mockAuth = jest.fn(() => ({ isLoaded: true, isSignedIn: false }))
jest.mock('@/auth/context', () => ({
  useAuthContext: () => mockAuth(),
}))
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

beforeEach(() => {
  window.history.replaceState(null, '', '/reader/sample')
  mockAuth.mockReturnValue({ isLoaded: true, isSignedIn: false })
  ;(global as unknown as { chrome?: unknown }).chrome = undefined
})

function installExtension() {
  setRuntimeEnv({ ENX_EXTENSION_ID: 'test-ext-id' })
  const sendMessage = jest.fn((_id, _m, cb) => cb({ ok: true, version: '1' }))
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage },
  }
  return sendMessage
}

it('offers the extension when it is not installed', async () => {
  setRuntimeEnv({
    ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/enx',
  })
  render(<SampleArticlePage />)

  const installLink = await screen.findByRole('link', {
    name: 'Install the Catglish extension',
  })
  expect(installLink).toHaveAttribute(
    'href',
    'https://chromewebstore.google.com/detail/enx'
  )
  expect(installLink.closest('p')).toHaveClass(
    'border-warning',
    'bg-warning-muted',
    'text-warning-foreground'
  )
})

it('does not offer the extension when it is installed', async () => {
  const sendMessage = installExtension()
  render(<SampleArticlePage />)

  await waitFor(() => expect(sendMessage).toHaveBeenCalled())
  expect(
    screen.queryByText(/Install the Catglish extension/)
  ).not.toBeInTheDocument()
})

it('asks the extension to enable learning mode on this tab', async () => {
  const sendMessage = installExtension()
  render(<SampleArticlePage />)

  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(
      'test-ext-id',
      expect.objectContaining({ type: 'enx:enable-reader' }),
      expect.any(Function)
    )
  )
})

it('shows the sample article in the Reader article element, one paragraph per block', async () => {
  const { container } = render(<SampleArticlePage />)
  await screen.findByText(/Install the Catglish extension/)

  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'The Quiet Power of a Short Walk',
    })
  ).toBeInTheDocument()
  const article = container.querySelector('article#enx-reader-article')
  const paragraphs = article?.querySelectorAll('p') ?? []
  expect(paragraphs).toHaveLength(4)
  expect(paragraphs[0]).toHaveTextContent(
    /^Most of us have had the experience: you're stuck on a problem/
  )
  expect(paragraphs[3]).toHaveTextContent(
    /let your feet do some of the work\.$/
  )
})

describe.each([
  ['signed out', true, false],
  ['signed in', true, true],
  ['unresolved', false, false],
] as const)('return navigation when %s', (_state, isLoaded, isSignedIn) => {
  beforeEach(() => {
    mockAuth.mockReturnValue({ isLoaded, isSignedIn })
  })

  it.each([
    ['en', 'en', '/'],
    ['zh', 'en', '/zh'],
    ['en', 'zh', '/en'],
    ['zh', 'zh', '/'],
    ['https://evil.example', 'zh', '/'],
  ] as const)(
    'returns to landing language %s under %s default',
    async (lang, defaultLanguage, href) => {
      setRuntimeEnv({ UI_DEFAULT_LANGUAGE: defaultLanguage })
      window.history.replaceState(
        null,
        '',
        `/reader/sample?source=landing&lang=${encodeURIComponent(lang)}`
      )
      render(<SampleArticlePage />)
      await screen.findByText(/Install the Catglish extension/)
      expect(
        screen.getByRole('link', { name: 'Back to home' })
      ).toHaveAttribute('href', href)
      expect(
        screen.queryByRole('link', { name: /Back to Reader|Go to app/ })
      ).not.toBeInTheDocument()
    }
  )

  it('returns to Reader with an explicit Reader source', async () => {
    window.history.replaceState(null, '', '/reader/sample?source=reader')
    render(<SampleArticlePage />)
    await screen.findByText(/Install the Catglish extension/)
    expect(
      screen.getByRole('link', { name: 'Back to Reader' })
    ).toHaveAttribute('href', '/reader')
    expect(
      screen.queryByRole('link', { name: /Back to home|Go to app/ })
    ).not.toBeInTheDocument()
  })

  it.each(['', '?source=https://evil.example'])(
    'uses auth for direct or invalid source %s',
    async (query) => {
      setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' })
      window.history.replaceState(null, '', '/reader/sample' + query)
      render(<SampleArticlePage />)
      await screen.findByText(/Install the Catglish extension/)
      const links = screen.queryAllByRole('link', {
        name: /Back to home|Back to Reader|Go to app/,
      })
      if (!isLoaded) {
        expect(links).toHaveLength(0)
      } else {
        expect(links).toHaveLength(1)
        expect(links[0]).toHaveAccessibleName(
          isSignedIn ? 'Go to app' : 'Back to home'
        )
        expect(links[0]).toHaveAttribute('href', isSignedIn ? '/app' : '/')
      }
    }
  )
})
