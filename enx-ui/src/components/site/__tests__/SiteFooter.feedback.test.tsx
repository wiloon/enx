import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import { LEGAL } from '@/lib/legal'
import { renderWithIntl } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import SiteFooter from '../SiteFooter'

let mockPathname = '/zh/privacy'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}))

let mockAuth = { isLoaded: true, isSignedIn: false }
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({
    ...mockAuth,
    user: null,
    signIn: jest.fn(),
    logout: jest.fn(),
  }),
}))

const fetchMock = jest.fn()

beforeEach(() => {
  mockPathname = '/zh/privacy'
  mockAuth = { isLoaded: true, isSignedIn: false }
  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({ success: true, recorded: true }),
  })
  global.fetch = fetchMock as unknown as typeof fetch
  window.history.pushState({}, '', '/zh/privacy?token=secret#top')
})

afterEach(() => setRuntimeEnv({}))

const trigger = (name: string) =>
  within(screen.getByRole('contentinfo')).getByRole('button', { name })

describe.each([
  ['en', 'Send feedback'],
  ['zh', '发送反馈'],
] as const)('the footer feedback entry (%s page)', (language, label) => {
  it('shows the trigger label', () => {
    renderWithIntl(<SiteFooter />, language)
    expect(trigger(label)).toBeInTheDocument()
  })
})

describe('signed in', () => {
  it('opens the feedback dialog with the cleaned page URL and thanks the user after sending', async () => {
    mockAuth = { isLoaded: true, isSignedIn: true }
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    const dialog = screen.getByRole('dialog', { name: 'Send feedback' })
    fireEvent.change(
      within(dialog).getByRole('textbox', { name: 'Your feedback' }),
      {
        target: { value: 'Great site' },
      }
    )
    fireEvent.click(within(dialog).getByRole('button', { name: /^send/i }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/feedback')
    expect(JSON.parse(init.body).url).toBe('http://localhost/zh/privacy')
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('signed out, global edition', () => {
  it('offers sign-in back to this page and an email, and sends nothing', () => {
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    const dialog = screen.getByRole('dialog')
    expect(
      within(dialog).getByRole('link', { name: 'Sign in to send feedback' })
    ).toHaveAttribute('href', '/sign-in?redirect_url=%2Fzh%2Fprivacy')
    expect(
      within(dialog).getByRole('link', { name: 'Email us' })
    ).toHaveAttribute('href', `mailto:${LEGAL.contactEmail}`)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('signed out, China edition', () => {
  it('offers only the email, with the China contact address and no sign-in link', () => {
    setRuntimeEnv({ EDITION: 'cn' })
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    const dialog = screen.getByRole('dialog')
    const links = within(dialog).getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAccessibleName('Email us')
    expect(links[0]).toHaveAttribute(
      'href',
      `mailto:${CN_EDITION_PROFILE.contactEmail}`
    )
    const hrefs = Array.from(
      screen.getByRole('contentinfo').querySelectorAll('a')
    ).map((a) => a.getAttribute('href'))
    expect(hrefs.join(' ')).not.toContain('/sign-in')
  })
})

describe('while auth is loading', () => {
  it('does nothing when clicked', () => {
    mockAuth = { isLoaded: false, isSignedIn: false }
    renderWithIntl(<SiteFooter />)
    fireEvent.click(trigger('Send feedback'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
