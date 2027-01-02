import '@/test-utils/catalogLabels'
import { renderWithIntl } from '@/test-utils/intl'
import { render, screen } from '@testing-library/react'
import AppSidebar from '../AppSidebar'
import { SITE } from '@/lib/site'
import { setRuntimeEnv } from '@/test/runtimeEnv'

const mockPathname = jest.fn()
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname(),
}))

const mockUseIsAdmin = jest.fn()
jest.mock('@/hooks/useIsAdmin', () => ({
  useIsAdmin: () => mockUseIsAdmin(),
}))

// Covered in SidebarVersions.test.tsx; keeps these tests off the network.
jest.mock('../SidebarVersions', () => ({
  __esModule: true,
  default: () => null,
}))

beforeEach(() => {
  jest.clearAllMocks()
  setRuntimeEnv({})
  mockUseIsAdmin.mockReturnValue({ isAdmin: false, isLoading: false })
})

describe.each(['desktop', 'drawer'])(
  'reading links in the %s navigation',
  (surface) => {
    it.each([
      ['', '', '', null],
      [
        'true',
        '',
        '',
        { label: 'Reading Positions', path: '/reading-positions' },
      ],
      [
        '',
        'true',
        '',
        { label: 'Pinned Sentences', path: '/pinned-sentences' },
      ],
      ['', '', 'true', { label: 'Review', path: '/review' }],
    ] as const)(
      'gates each feature with positions=%j, pins=%j and review=%j',
      (positions, pins, review, active) => {
        setRuntimeEnv({
          ENX_READING_POSITIONS_ENABLED: positions,
          ENX_PINNED_SENTENCES_ENABLED: pins,
          ENX_REVIEW_ENABLED: review,
        })
        mockPathname.mockReturnValue(active?.path ?? '/app')
        render(
          <AppSidebar
            onNavigate={surface === 'drawer' ? jest.fn() : undefined}
          />
        )

        if (active) {
          expect(
            screen.getByRole('link', { name: active.label, current: 'page' })
          ).toHaveAttribute('href', active.path)
        }
        for (const label of [
          'Reading Positions',
          'Pinned Sentences',
          'Review',
        ]) {
          if (label !== active?.label) {
            expect(
              screen.queryByRole('link', { name: label })
            ).not.toBeInTheDocument()
          }
        }
      }
    )
  }
)

it.each(['desktop', 'drawer'])(
  'uses the English destination labels in the China %s navigation under a Chinese provider',
  (surface) => {
    setRuntimeEnv({ EDITION: 'cn' })
    mockPathname.mockReturnValue('/settings')
    renderWithIntl(
      <AppSidebar onNavigate={surface === 'drawer' ? jest.fn() : undefined} />,
      'zh'
    )

    expect(screen.getByRole('link', { name: 'Saved Links' })).toHaveAttribute(
      'href',
      '/saved'
    )
    expect(
      screen.getByRole('link', { name: 'Account Preferences', current: 'page' })
    ).toHaveAttribute('href', '/settings')
  }
)

it('offers the public Help center from the app navigation', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)
  expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute(
    'href',
    '/help'
  )
})

it('offers Check setup back to /welcome beside Help (ADR-047 #873)', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)
  const checkSetup = screen.getByRole('link', { name: 'Check setup' })
  expect(checkSetup).toHaveAttribute('href', '/welcome')
  expect(checkSetup.querySelector('svg')).toHaveClass('lucide-list-checks')
})

it('renders every navigation destination', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)

  for (const label of [
    'Home',
    'Word Lookup',
    'Rephrase',
    'Reader',
    'Reading Stats',
    'Account Preferences',
    'Invite friends',
    'Back to site',
  ]) {
    expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
  }
})

// Billing and Account live in the top bar's account menu (#211); the
// footer keeps the app-wide utilities.
it('ends with Settings, Invite friends, Help, Check setup and Back to site', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)

  const labels = screen.getAllByRole('link').map((l) => l.textContent?.trim())
  const footer = labels.slice(labels.indexOf('Account Preferences'))
  expect(footer.slice(0, 5)).toEqual([
    'Account Preferences',
    'Invite friends',
    'Help',
    'Check setup',
    'Back to site',
  ])
  expect(screen.getByRole('link', { name: 'Invite friends' })).toHaveAttribute(
    'href',
    '/invite'
  )
  expect(
    screen.queryByRole('link', { name: 'Billing' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Account' })
  ).not.toBeInTheDocument()
})

// "Back to site" points at '/', which is a prefix of every route, so the
// generic prefix rule would light it up everywhere (ADR-027 decision 4).
it('never marks "Back to site" as the current page inside the app', () => {
  for (const pathname of ['/app', '/reader/history', '/billing']) {
    mockPathname.mockReturnValue(pathname)
    const { unmount } = render(<AppSidebar />)
    expect(
      screen.getByRole('link', { name: 'Back to site' })
    ).not.toHaveAttribute('aria-current')
    unmount()
  }
})

it('shows no pre-rename product names', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)

  expect(screen.queryByText(/Catseye|ENX/)).not.toBeInTheDocument()
})

it('marks only the current route as active', () => {
  mockPathname.mockReturnValue('/rephrase')
  render(<AppSidebar />)

  expect(screen.getByRole('link', { name: 'Rephrase' })).toHaveAttribute(
    'aria-current',
    'page'
  )
  expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute(
    'aria-current'
  )
})

it('keeps a section active on its nested routes', () => {
  mockPathname.mockReturnValue('/stats/weekly')
  render(<AppSidebar />)

  expect(screen.getByRole('link', { name: 'Reading Stats' })).toHaveAttribute(
    'aria-current',
    'page'
  )
})

it('closes the drawer when a link is chosen', () => {
  mockPathname.mockReturnValue('/app')
  const onNavigate = jest.fn()
  render(<AppSidebar onNavigate={onNavigate} />)

  const link = screen.getByRole('link', { name: 'Word Lookup' })
  // jsdom can't navigate and logs an error when a click would; React's own
  // click handler still runs.
  link.addEventListener('click', (e) => e.preventDefault())
  link.click()
  expect(onNavigate).toHaveBeenCalled()
})

it('hides the Admin group for a non-admin', () => {
  mockPathname.mockReturnValue('/app')
  mockUseIsAdmin.mockReturnValue({ isAdmin: false, isLoading: false })
  render(<AppSidebar />)

  expect(screen.queryByText('Admin')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Dictionary' })
  ).not.toBeInTheDocument()
})

it('shows the Admin group for an admin', () => {
  mockPathname.mockReturnValue('/app')
  mockUseIsAdmin.mockReturnValue({ isAdmin: true, isLoading: false })
  render(<AppSidebar />)

  expect(screen.getByText('Admin')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Dictionary' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Feedback' })).toHaveAttribute(
    'href',
    '/admin/feedback'
  )
  expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute(
    'href',
    '/admin/users'
  )
  expect(
    screen.getByRole('link', { name: 'AI definitions' })
  ).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Funnel' })).toHaveAttribute(
    'href',
    '/admin/funnel'
  )
  expect(screen.getByRole('link', { name: 'Beta' })).toHaveAttribute(
    'href',
    '/admin/beta'
  )
})

it('hides the admin Beta item for a non-admin', () => {
  mockPathname.mockReturnValue('/app')
  mockUseIsAdmin.mockReturnValue({ isAdmin: false, isLoading: false })
  render(<AppSidebar />)

  expect(screen.queryByRole('link', { name: 'Beta' })).not.toBeInTheDocument()
})

it('marks the product as Beta and links to GitHub', () => {
  mockPathname.mockReturnValue('/app')
  render(<AppSidebar />)

  expect(screen.getByText('Beta')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
    'href',
    SITE.githubUrl
  )
})
