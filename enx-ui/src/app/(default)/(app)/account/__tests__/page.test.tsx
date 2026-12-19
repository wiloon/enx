import { setRuntimeEnv } from '@/test/runtimeEnv'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AccountPage from '../page'
import { apiService } from '@/services/api'
import type { BillingMeData, MeData, ReferralMeData } from '@/types'
import type { BetaMembership } from '@/types/meBeta'

jest.mock('@/services/api', () => ({
  apiService: {
    getMe: jest.fn(),
    getBillingMe: jest.fn(),
    getReferralMe: jest.fn(),
  },
}))

jest.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false }),
}))
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ subject: 'clerk-user' }),
}))

const api = apiService as jest.Mocked<typeof apiService>

const AVATAR = 'https://img.clerk.com/alice.png'
const INVITE = 'https://catglish.app/r/ALICE42'

const me: MeData = {
  id: 'u_42',
  name: 'Alice Smith',
  email: 'alice@example.com',
  status: 'active',
  isAdmin: false,
  avatarUrl: AVATAR,
  createdAt: '2026-03-04T10:00:00Z',
  betaPrograms: [],
}

const billing: BillingMeData = {
  subscription: { status: 'active', plan: 'pro', currentPeriodEnd: 0 },
  credits: {
    subscriptionBalance: 1000,
    topupBalance: 200,
    trialBalance: 50,
    trialExpiresAt: null,
  },
}

const referral: ReferralMeData = {
  code: 'ALICE42',
  link: INVITE,
  invited: 0,
  paid: 0,
  pendingRewards: [],
  totalEarned: 0,
}

const writeText = jest.fn()

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <AccountPage />
    </QueryClientProvider>
  )
}

const card = (title: string) =>
  screen
    .getByRole('heading', { name: title })
    .closest<HTMLElement>('[data-slot="card"]')!

beforeEach(() => {
  jest.resetAllMocks()
  api.getMe.mockResolvedValue({ success: true, data: me })
  api.getBillingMe.mockResolvedValue({ success: true, data: billing })
  api.getReferralMe.mockResolvedValue({ success: true, data: referral })
  writeText.mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
})

it('shows the profile: avatar, name, email and join date', async () => {
  renderPage()

  expect(await screen.findByText('alice@example.com')).toBeInTheDocument()
  const profile = within(card('Profile'))
  expect(profile.getByText('Alice Smith')).toBeInTheDocument()
  expect(profile.getByText('Joined March 4, 2026')).toBeInTheDocument()
  expect(card('Profile').querySelector('img')).toHaveAttribute('src', AVATAR)
})

// The response has no betaMemberships, as from an older API.
it('shows the Beta Tester badge from betaPrograms and no history without betaMemberships', async () => {
  api.getMe.mockResolvedValue({
    success: true,
    data: { ...me, betaPrograms: ['Spring beta'] },
  })
  renderPage()

  expect(await screen.findByText('Beta Tester')).toBeInTheDocument()
  expect(within(card('Profile')).getByText('Beta Tester')).toBeInTheDocument()
  expect(screen.queryByText('Beta participant')).not.toBeInTheDocument()
  expect(screen.queryByText('Beta history')).not.toBeInTheDocument()
})

it('shows no Beta Tester badge without an active beta program', async () => {
  renderPage()

  await screen.findByText('alice@example.com')
  expect(screen.queryByText('Beta Tester')).not.toBeInTheDocument()
})

it('shows the enx user ID for support and copies it', async () => {
  renderPage()

  expect(await screen.findByText('u_42')).toBeInTheDocument()
  const id = within(card('Account ID'))
  expect(id.getByText(/share this with support/i)).toBeInTheDocument()

  await act(async () => {
    fireEvent.click(id.getByRole('button', { name: 'Copy account ID' }))
  })
  expect(writeText).toHaveBeenCalledWith('u_42')
  expect(id.getByRole('button', { name: 'Copy account ID' })).toHaveTextContent(
    'Copied'
  )
})

it('summarises the plan and credits and links to Billing', async () => {
  renderPage()

  expect(await screen.findByText('Pro member')).toBeInTheDocument()
  const plan = within(card('Plan & credits'))
  expect(plan.getByText('1,250 credits')).toBeInTheDocument()
  expect(plan.getByRole('link', { name: /billing/i })).toHaveAttribute(
    'href',
    '/billing'
  )
})

it('shows the invite link, copies it and links to the invite page', async () => {
  renderPage()

  const invite = within(card('Invite friends'))
  expect(await invite.findByDisplayValue(INVITE)).toHaveAttribute('readonly')

  await act(async () => {
    fireEvent.click(invite.getByRole('button', { name: 'Copy link' }))
  })
  expect(writeText).toHaveBeenCalledWith(INVITE)
  expect(invite.getByRole('link', { name: /invites/i })).toHaveAttribute(
    'href',
    '/invite'
  )
})

// Changing the name, email or picture happens in Clerk's own UI; this page
// only shows the account (#211).
it('is read-only', async () => {
  renderPage()

  await screen.findByText('u_42')
  await screen.findByDisplayValue(INVITE)
  expect(
    screen.queryByRole('button', { name: /manage account|edit/i })
  ).not.toBeInTheDocument()
  for (const box of screen.queryAllByRole('textbox')) {
    expect(box).toHaveAttribute('readonly')
  }
})

it('keeps the other cards when billing fails to load', async () => {
  api.getBillingMe.mockResolvedValue({ success: false, error: 'boom' })
  renderPage()

  expect(await screen.findByText('u_42')).toBeInTheDocument()
  expect(
    await within(card('Plan & credits')).findByText('boom')
  ).toBeInTheDocument()
  expect(
    within(card('Plan & credits')).getByRole('link', { name: /billing/i })
  ).toHaveAttribute('href', '/billing')
})

it('says so when the account fails to load', async () => {
  api.getMe.mockResolvedValue({ success: false, error: 'Unauthorized' })
  renderPage()

  expect(await screen.findByText('Unauthorized')).toBeInTheDocument()
})

// ADR-123 Decision 7: the member sees their own beta history.
const active: BetaMembership = {
  program: 'Spring beta',
  startedAt: '2026-03-04T10:00:00Z',
  endedAt: null,
  endReason: null,
  programEndsAt: '2026-06-30T12:00:00Z',
}
const ended: BetaMembership = {
  program: 'Winter beta',
  startedAt: '2025-11-01T10:00:00Z',
  endedAt: '2026-01-15T12:00:00Z',
  endReason: 'program_ended',
  programEndsAt: '2026-01-15T12:00:00Z',
}
const removed: BetaMembership = {
  program: 'Autumn beta',
  startedAt: '2025-09-02T10:00:00Z',
  endedAt: '2025-10-20T12:00:00Z',
  endReason: 'removed',
  programEndsAt: '2025-12-31T12:00:00Z',
}

function withMemberships(
  betaMemberships: BetaMembership[],
  betaPrograms: string[] = []
) {
  api.getMe.mockResolvedValue({
    success: true,
    data: { ...me, betaPrograms, betaMemberships },
  })
}

const historyRow = (program: string) =>
  within(card('Beta history')).getByText(program).closest<HTMLElement>('li')!

it('shows an active membership as Beta Tester with an ongoing row that ends on a date', async () => {
  withMemberships([active], ['Spring beta'])
  renderPage()

  expect(await screen.findByText('Beta Tester')).toBeInTheDocument()
  expect(screen.queryByText('Beta participant')).not.toBeInTheDocument()
  const row = within(historyRow('Spring beta'))
  expect(row.getByText(/Joined March 4, 2026/)).toBeInTheDocument()
  expect(row.getByText(/Ongoing, ends June 30, 2026/)).toBeInTheDocument()
})

it('shows a legacy active membership as plain Ongoing', async () => {
  withMemberships([{ ...active, programEndsAt: null }], ['Spring beta'])
  renderPage()

  expect(await screen.findByText('Beta Tester')).toBeInTheDocument()
  const row = within(historyRow('Spring beta'))
  expect(row.getByText('Ongoing')).toBeInTheDocument()
  expect(row.queryByText(/ends/)).not.toBeInTheDocument()
})

it('shows Beta participant, not Beta Tester, once every membership has ended', async () => {
  withMemberships([ended, removed])
  renderPage()

  expect(await screen.findByText('Beta participant')).toBeInTheDocument()
  expect(screen.queryByText('Beta Tester')).not.toBeInTheDocument()
  const winter = within(historyRow('Winter beta'))
  expect(winter.getByText(/Joined November 1, 2025/)).toBeInTheDocument()
  expect(
    winter.getByText(/Ended January 15, 2026 \(program ended\)/)
  ).toBeInTheDocument()
  const autumn = within(historyRow('Autumn beta'))
  expect(autumn.getByText(/Joined September 2, 2025/)).toBeInTheDocument()
  expect(
    autumn.getByText(/Ended October 20, 2025 \(removed\)/)
  ).toBeInTheDocument()
})

it('shows only Beta Tester for mixed memberships, each row with its own status', async () => {
  withMemberships([active, ended, removed], ['Spring beta'])
  renderPage()

  expect(await screen.findByText('Beta Tester')).toBeInTheDocument()
  expect(screen.queryByText('Beta participant')).not.toBeInTheDocument()
  const rows = within(card('Beta history')).getAllByRole('listitem')
  expect(rows.map((r) => within(r).getByText(/ beta$/).textContent)).toEqual([
    'Spring beta',
    'Winter beta',
    'Autumn beta',
  ])
  expect(
    within(historyRow('Spring beta')).getByText(/Ongoing, ends/)
  ).toBeInTheDocument()
  expect(
    within(historyRow('Winter beta')).getByText(/\(program ended\)/)
  ).toBeInTheDocument()
  expect(
    within(historyRow('Autumn beta')).getByText(/\(removed\)/)
  ).toBeInTheDocument()
})

it('shows neither mark nor history for an empty membership list', async () => {
  withMemberships([])
  renderPage()

  await screen.findByText('alice@example.com')
  expect(screen.queryByText('Beta Tester')).not.toBeInTheDocument()
  expect(screen.queryByText('Beta participant')).not.toBeInTheDocument()
  expect(screen.queryByText('Beta history')).not.toBeInTheDocument()
})

afterEach(() => setRuntimeEnv({}))

it('shows an email-less China account without a billing link', async () => {
  setRuntimeEnv({ EDITION: 'cn' })
  api.getMe.mockResolvedValue({ success: true, data: { ...me, email: '' } })
  renderPage()
  expect(await screen.findByText('Alice Smith')).toBeInTheDocument()
  expect(screen.getByText('u_42')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /billing/i })).toBeNull()
})
