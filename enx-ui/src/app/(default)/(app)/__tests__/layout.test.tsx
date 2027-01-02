import { fireEvent, render, screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/intl'
import {
  clearLookupHandoff,
  consumeLookupHandoff,
  stashLookupHandoff,
} from '@/lib/lookupHandoff'

// Regression guard (ADR-015 / ADR-016): a signed-out visit to any app-area
// route must redirect to the dedicated /sign-in route.
jest.mock('@/auth/RedirectToSignIn', () => ({
  __esModule: true,
  default: () => <div data-testid="redirect-to-sign-in" />,
}))

const mockAccountDisabled = jest.fn(() => false)
jest.mock('@/hooks/useAccountDisabled', () => ({
  useAccountDisabled: () => mockAccountDisabled(),
}))

jest.mock('@/components/app/AppShell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-shell">{children}</div>
  ),
}))

const refresh = jest.fn()
const mockPathname = jest.fn(() => '/app')
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => mockPathname(),
}))

const mockUseAuth = jest.fn()
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => mockUseAuth() }))

import AppLayout from '../layout'

beforeEach(() => {
  jest.clearAllMocks()
  clearLookupHandoff()
  mockPathname.mockReturnValue('/app')
  mockAccountDisabled.mockReturnValue(false)
})

it('redirects to /sign-in when signed out', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: false, isLoading: false })

  render(<AppLayout>page</AppLayout>)

  expect(screen.getByTestId('redirect-to-sign-in')).toBeInTheDocument()
  expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument()
})

it('shows a loading state while Clerk is still resolving', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: false, isLoading: true })

  render(<AppLayout>page</AppLayout>)

  expect(screen.getByText('Loading...')).toBeInTheDocument()
  expect(screen.queryByTestId('redirect-to-sign-in')).not.toBeInTheDocument()
})

it('renders the shell and children for a signed-in user', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false })

  renderWithIntl(<AppLayout>protected content</AppLayout>, 'en')

  expect(screen.getByTestId('app-shell')).toBeInTheDocument()
  expect(screen.getByText('protected content')).toBeInTheDocument()
})

// Clerk's client-side return from a Chinese sign-in keeps that page's root
// layout (locale zh); the English app area must re-render it in English.
it('refreshes a stale Chinese layout for a signed-in user', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false })

  renderWithIntl(<AppLayout>protected content</AppLayout>, 'zh')

  expect(refresh).toHaveBeenCalledTimes(1)
})

it('does not refresh when the layout is already English', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false })

  renderWithIntl(<AppLayout>protected content</AppLayout>, 'en')

  expect(refresh).not.toHaveBeenCalled()
})

// ADR-062 Decision 5: once enx-api says the account is disabled, the app
// shows that instead of pages that would keep calling it.
it('shows the disabled notice instead of the app for a disabled account', () => {
  const logout = jest.fn()
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    isLoading: false,
    logout,
  })
  mockAccountDisabled.mockReturnValue(true)

  renderWithIntl(<AppLayout>protected content</AppLayout>, 'en')

  expect(
    screen.getByText('This account has been disabled.')
  ).toBeInTheDocument()
  expect(screen.queryByText('protected content')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(logout).toHaveBeenCalled()
})

it('refreshes a stale Chinese layout on the disabled notice too', () => {
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    isLoading: false,
    logout: jest.fn(),
  })
  mockAccountDisabled.mockReturnValue(true)

  renderWithIntl(<AppLayout>protected content</AppLayout>, 'zh')

  expect(refresh).toHaveBeenCalledTimes(1)
})

it('lets review retain its server locale under the app shell', () => {
  mockPathname.mockReturnValue('/review')
  mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false })
  renderWithIntl(<AppLayout>review content</AppLayout>, 'zh')
  expect(screen.getByText('review content')).toBeVisible()
  expect(refresh).not.toHaveBeenCalled()
})

it('clears a pending lookup handoff when navigating away from /lookup, but keeps it for /lookup', () => {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, isLoading: false })
  const { rerender } = renderWithIntl(<AppLayout>home</AppLayout>, 'en')

  stashLookupHandoff('scratchpad')
  mockPathname.mockReturnValue('/words')
  rerender(<AppLayout>words</AppLayout>)
  expect(consumeLookupHandoff('scratchpad')).toBe(false)

  stashLookupHandoff('scratchpad')
  mockPathname.mockReturnValue('/lookup')
  rerender(<AppLayout>lookup</AppLayout>)
  expect(consumeLookupHandoff('scratchpad')).toBe(true)
})
