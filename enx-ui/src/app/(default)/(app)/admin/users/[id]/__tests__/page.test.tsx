import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AdminUserPage from '../page'
import { apiService } from '@/services/api'
import type { AdminLedgerEntry, AdminUserDetail } from '@/types'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'u1' }),
  useRouter: () => ({ push: mockPush }),
}))

jest.mock('@/services/api', () => ({
  apiService: {
    adminGetUser: jest.fn(),
    adminListUserTransactions: jest.fn(),
    adminAdjustCredits: jest.fn(),
    adminUserAction: jest.fn(),
    adminDeleteUser: jest.fn(),
  },
}))

const mockGetUser = apiService.adminGetUser as jest.Mock
const mockLedger = apiService.adminListUserTransactions as jest.Mock

function days(counts: Record<string, number>) {
  const out = []
  for (let d = 17; d <= 46; d++) {
    const date = new Date(Date.UTC(2026, 8, d)).toISOString().slice(0, 10)
    out.push({ date, count: counts[date] ?? 0 })
  }
  return out
}

function detail(
  overrides: Partial<AdminUserDetail['user']> = {}
): AdminUserDetail {
  return {
    user: {
      id: 'u1',
      email: 'reader@example.com',
      name: 'Reader',
      status: 'active',
      createdAt: '2026-10-01T08:00:00Z',
      lastLoginAt: '2026-10-15T09:30:00Z',
      plan: 'pro',
      subscriptionStatus: 'active',
      balances: {
        subscription: 400,
        topup: 120,
        trial: 60,
        trialExpiresAt: '2026-10-20T00:00:00Z',
        total: 580,
      },
      totals: {
        paid: 900,
        gifted: 25,
        trial: 100,
        consumed: 385,
        clawedBack: 90,
      },
      hadClawback: true,
      stripeCustomerId: 'cus_123',
      stripeDashboardUrl: 'https://dashboard.stripe.com/test/customers/cus_123',
      ...overrides,
    },
    dailyLookups: days({ '2026-10-16': 4, '2026-10-14': 3 }),
    aiSpend: [
      { feature: 'translate_sentence', credits: 120 },
      { feature: 'idiom_notes', credits: 30 },
    ],
    betaMemberships: [
      {
        programId: 'p1',
        program: 'Spring beta',
        startedAt: '2026-10-02T08:00:00Z',
        endedAt: null,
        endReason: null,
        creditsGranted: 500,
      },
      {
        programId: 'p0',
        program: 'Winter beta',
        startedAt: '2026-01-05T08:00:00Z',
        endedAt: '2026-03-01T00:00:00Z',
        endReason: 'program_ended',
        creditsGranted: 300,
      },
    ],
  }
}

function entry(overrides: Partial<AdminLedgerEntry>): AdminLedgerEntry {
  return {
    id: 't1',
    type: 'GRANT_TOPUP',
    amount: 300,
    balanceAfter: 300,
    totalBalanceAfter: 300,
    feature: '',
    note: '',
    createdAt: '2026-10-02T10:00:00Z',
    source: 'stripe',
    ...overrides,
  }
}

function ok<T>(data: T) {
  return { success: true, data: { success: true, ...data } }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <AdminUserPage />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  mockGetUser.mockResolvedValue(ok(detail()))
  mockLedger.mockResolvedValue(ok({ transactions: [], next: '' }))
})

it('shows the account, its balances by pool and where credits came from', async () => {
  renderPage()

  expect(
    await screen.findByRole('heading', { name: 'reader@example.com' })
  ).toBeInTheDocument()
  const balances = screen.getByRole('region', { name: 'Balances' })
  expect(within(balances).getByText('580')).toBeInTheDocument()
  expect(within(balances).getByText('400')).toBeInTheDocument()
  expect(within(balances).getByText('120')).toBeInTheDocument()
  expect(within(balances).getByText('60')).toBeInTheDocument()
  expect(within(balances).getByText('expires 2026-10-20')).toBeInTheDocument()

  const totals = screen.getByRole('region', { name: 'Lifetime' })
  expect(within(totals).getByText('900')).toBeInTheDocument()
  expect(within(totals).getByText('385')).toBeInTheDocument()
  expect(within(totals).getByText('90')).toBeInTheDocument()
  expect(mockGetUser).toHaveBeenCalledWith('u1')
})

async function renderBeta(beta: number, betaExpiresAt: number | null) {
  const balances = {
    ...detail().user.balances,
    beta,
    betaExpiresAt,
  }
  mockGetUser.mockResolvedValue(ok(detail({ balances })))
  renderPage()
  await screen.findByRole('heading', { name: 'reader@example.com' })
  return within(screen.getByRole('region', { name: 'Balances' }))
}

it('shows the Beta balance with its UTC expiry date', async () => {
  // 2026-11-05T23:30:00Z: a local-time date could differ.
  const balances = await renderBeta(500, Date.UTC(2026, 10, 5, 23, 30) / 1000)

  expect(balances.getByText('Beta')).toBeInTheDocument()
  expect(balances.getByText('500')).toBeInTheDocument()
  expect(balances.getByText('expires 2026-11-05')).toBeInTheDocument()
})

it('shows Beta 0 and no expiry when the pool is empty or expired', async () => {
  const balances = await renderBeta(0, null)

  expect(balances.getByText('Beta')).toBeInTheDocument()
  expect(balances.getByText('0')).toBeInTheDocument()
  // Only the trial row still shows its expiry.
  expect(balances.getAllByText(/^expires /)).toHaveLength(1)
})

// ADR-049 Decision 12: counts only, never the words or pages themselves.
it('shows lookups per UTC day and AI spend by feature over the last 30 days', async () => {
  renderPage()

  const usage = await screen.findByRole('region', { name: 'Last 30 days' })
  expect(within(usage).getByText('7 lookups')).toBeInTheDocument()
  expect(within(usage).getByTitle('2026-10-16: 4 lookups')).toBeInTheDocument()
  expect(within(usage).getByTitle('2026-09-17: 0 lookups')).toBeInTheDocument()
  const spend = within(usage).getByRole('table', { name: 'AI spend' })
  const first = within(spend).getAllByRole('row')[1]
  expect(first).toHaveTextContent('translate_sentence')
  expect(first).toHaveTextContent('120')
})

// ADR-102 Decision 7: every membership, ended ones included.
it('lists active and ended beta memberships with their dates and credits', async () => {
  renderPage()

  const beta = await screen.findByRole('region', { name: 'Beta memberships' })
  const rows = within(
    within(beta).getByRole('table', { name: 'Beta memberships' })
  ).getAllByRole('row')
  expect(rows).toHaveLength(3)
  expect(rows[1]).toHaveTextContent('Spring beta')
  expect(rows[1]).toHaveTextContent('2026-10-02')
  expect(rows[1]).toHaveTextContent('Active')
  expect(rows[1]).toHaveTextContent('500')
  expect(rows[2]).toHaveTextContent('Winter beta')
  expect(rows[2]).toHaveTextContent('2026-01-05')
  expect(rows[2]).toHaveTextContent('2026-03-01')
  expect(rows[2]).toHaveTextContent('program_ended')
  expect(rows[2]).toHaveTextContent('300')
})

it('says when the user has no beta memberships', async () => {
  mockGetUser.mockResolvedValue(ok({ ...detail(), betaMemberships: [] }))
  renderPage()

  const beta = await screen.findByRole('region', { name: 'Beta memberships' })
  expect(within(beta).getByText('No beta memberships.')).toBeInTheDocument()
})

it('says when there was no AI spend', async () => {
  mockGetUser.mockResolvedValue(ok({ ...detail(), aiSpend: [] }))
  renderPage()

  const usage = await screen.findByRole('region', { name: 'Last 30 days' })
  expect(within(usage).getByText('No AI spend.')).toBeInTheDocument()
})

it('links to the customer in the Stripe Dashboard, in a new tab', async () => {
  renderPage()

  const link = await screen.findByRole('link', { name: /Stripe Dashboard/ })
  expect(link).toHaveAttribute(
    'href',
    'https://dashboard.stripe.com/test/customers/cus_123'
  )
  expect(link).toHaveAttribute('target', '_blank')
})

it('says there is no Stripe customer for a user who never paid', async () => {
  mockGetUser.mockResolvedValue(
    ok(detail({ stripeCustomerId: '', stripeDashboardUrl: '' }))
  )
  renderPage()

  expect(await screen.findByText('No Stripe customer')).toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: /Stripe Dashboard/ })
  ).not.toBeInTheDocument()
})

it('says so for an unknown user', async () => {
  mockGetUser.mockResolvedValue({ success: false, error: 'no such user' })
  renderPage()

  expect(await screen.findByRole('alert')).toHaveTextContent('no such user')
})

// The jest process runs in America/Los_Angeles (jest.config.js): the admin
// sees the same browser-local times and days as the user timeline.
it('shows the ledger newest first in local time, with the total balance after, and loads older entries on request', async () => {
  mockLedger
    .mockResolvedValueOnce(
      ok({
        transactions: [
          entry({
            id: 't3',
            type: 'CLAWBACK',
            amount: -90,
            balanceAfter: 210,
            totalBalanceAfter: 480,
            note: 'ch_123',
            createdAt: '2026-11-06T01:30:00Z',
            source: 'refund',
          }),
          entry({
            id: 't2',
            type: 'GRANT_ADMIN',
            amount: 25,
            balanceAfter: 300,
            totalBalanceAfter: null,
            note: 'support comp',
            createdAt: '2026-10-04T10:00:00Z',
            source: 'admin',
          }),
        ],
        next: '1759572000000_2',
      })
    )
    .mockResolvedValueOnce(
      ok({
        transactions: [
          entry({
            id: 't1',
            type: 'SETTLE',
            amount: -40,
            balanceAfter: 275,
            totalBalanceAfter: 275,
            feature: 'translate_sentence',
            createdAt: '2026-10-03T10:00:00Z',
            source: 'ai',
          }),
        ],
        next: '',
      })
    )
  renderPage()

  const ledger = await screen.findByRole('region', { name: 'Ledger' })
  const rows = await within(ledger).findAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('Credits removed after refund')
  expect(rows[0]).toHaveTextContent('-90')
  expect(rows[0]).toHaveTextContent('Nov 5, 2026 · 17:30')
  expect(rows[0]).toHaveTextContent('balance 480')
  expect(rows[0]).toHaveTextContent('pool after: 210')
  expect(rows[0]).toHaveTextContent('source: refund')
  expect(rows[0]).toHaveTextContent('note: ch_123')
  expect(rows[0]).toHaveTextContent('CLAWBACK')
  expect(rows[1]).toHaveTextContent('Credits added by support')
  expect(rows[1]).toHaveTextContent('+25')
  expect(rows[1]).toHaveTextContent('Note from support: support comp')
  expect(rows[1]).toHaveTextContent('balance —')
  expect(rows[1]).toHaveTextContent('pool after: 300')
  expect(
    within(rows[0]).getByTitle(/Balance after this entry/)
  ).toBeInTheDocument()
  expect(mockLedger).toHaveBeenCalledWith('u1', '', '')

  fireEvent.click(within(ledger).getByRole('button', { name: 'Load more' }))

  expect(
    await within(ledger).findByText('Sentence translation')
  ).toBeInTheDocument()
  expect(within(ledger).getAllByRole('listitem')).toHaveLength(3)
  expect(
    within(ledger).getByText('SETTLE · translate_sentence')
  ).toBeInTheDocument()
  expect(mockLedger).toHaveBeenLastCalledWith('u1', '1759572000000_2', '')
  expect(
    within(ledger).queryByRole('button', { name: 'Load more' })
  ).not.toBeInTheDocument()
})

it('groups same-local-day AI spend like the user timeline, and expands into rows with their admin fields', async () => {
  mockLedger.mockResolvedValue(
    ok({
      transactions: [
        entry({
          id: 't4',
          type: 'SETTLE',
          feature: 'lookup_word_ai',
          amount: -1,
          createdAt: '2026-11-06T10:00:00Z',
          source: 'ai',
        }),
        entry({
          id: 't3',
          type: 'SETTLE',
          feature: 'lookup_word_ai',
          amount: -1,
          balanceAfter: 98,
          totalBalanceAfter: 98,
          createdAt: '2026-11-06T01:30:00Z',
          source: 'ai',
        }),
        entry({
          id: 't2',
          type: 'REFUND',
          feature: 'lookup_word_ai',
          amount: 1,
          createdAt: '2026-11-05T22:00:00Z',
          source: 'ai',
        }),
        entry({
          id: 't1',
          type: 'SETTLE',
          feature: 'lookup_word_ai',
          amount: -1,
          balanceAfter: 99,
          totalBalanceAfter: 99,
          createdAt: '2026-11-05T20:00:00Z',
          source: 'ai',
        }),
      ],
      next: '',
    })
  )
  renderPage()

  const ledger = await screen.findByRole('region', { name: 'Ledger' })
  const group = await within(ledger).findByRole('button', {
    name: /AI word lookup ×2/,
  })
  expect(group).toHaveTextContent('Nov 5, 2026')
  expect(group).toHaveTextContent('-2')
  expect(group).toHaveTextContent('balance 98')
  expect(within(ledger).getByText('Nov 6, 2026 · 02:00')).toBeInTheDocument()

  fireEvent.click(group)

  const rows = within(
    within(ledger).getByRole('list', { name: 'AI word lookup ×2' })
  ).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('17:30')
  expect(rows[0]).toHaveTextContent('SETTLE · lookup_word_ai')
  expect(rows[0]).toHaveTextContent('source: ai')
  expect(rows[0]).toHaveTextContent('pool after: 98')
  expect(rows[1]).toHaveTextContent('12:00')
  expect(rows[1]).toHaveTextContent('pool after: 99')
})

it('filters the ledger to used credits on the server', async () => {
  renderPage()
  const ledger = await screen.findByRole('region', { name: 'Ledger' })
  await waitFor(() => expect(mockLedger).toHaveBeenCalledWith('u1', '', ''))

  fireEvent.click(
    within(within(ledger).getByRole('group', { name: 'Filter' })).getByRole(
      'button',
      { name: 'Used' }
    )
  )

  await waitFor(() =>
    expect(mockLedger).toHaveBeenLastCalledWith('u1', '', 'out')
  )
})

it('reloads the balances and the ledger after an admin grant', async () => {
  ;(apiService.adminAdjustCredits as jest.Mock).mockResolvedValue(
    ok({ balance: 605 })
  )
  renderPage()
  const adjust = await screen.findByRole('region', { name: 'Adjust credits' })
  await waitFor(() => expect(mockLedger).toHaveBeenCalledTimes(1))

  fireEvent.change(within(adjust).getByLabelText('Credits'), {
    target: { value: '25' },
  })
  fireEvent.change(within(adjust).getByLabelText('Reason'), {
    target: { value: 'support comp' },
  })
  fireEvent.click(within(adjust).getByRole('button', { name: 'Grant credits' }))

  await waitFor(() => expect(mockGetUser).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(mockLedger).toHaveBeenCalledTimes(2))
  // By this user's enx ID: another account may share the email (#211).
  expect(apiService.adminAdjustCredits).toHaveBeenCalledWith('grant', {
    userId: 'u1',
    amount: 25,
    reason: 'support comp',
  })
})

it('keeps each ledger row on its own entry by id when a refetch reorders tied rows', async () => {
  const tied = (id: string, note: string) =>
    entry({
      id,
      type: 'GRANT_ADMIN',
      amount: 5,
      note,
      createdAt: '2026-10-02T10:00:00Z',
      source: 'admin',
    })
  mockLedger.mockResolvedValue(
    ok({ transactions: [tied('t2', 'second'), tied('t1', 'first')], next: '' })
  )
  ;(apiService.adminAdjustCredits as jest.Mock).mockResolvedValue(
    ok({ balance: 605 })
  )
  renderPage()
  const ledger = await screen.findByRole('region', { name: 'Ledger' })
  const first = (
    await within(ledger).findByText('Note from support: first')
  ).closest('li')

  mockLedger.mockResolvedValue(
    ok({ transactions: [tied('t1', 'first'), tied('t2', 'second')], next: '' })
  )
  const adjust = screen.getByRole('region', { name: 'Adjust credits' })
  fireEvent.change(within(adjust).getByLabelText('Credits'), {
    target: { value: '25' },
  })
  fireEvent.change(within(adjust).getByLabelText('Reason'), {
    target: { value: 'support comp' },
  })
  fireEvent.click(within(adjust).getByRole('button', { name: 'Grant credits' }))
  await waitFor(() => expect(mockLedger).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(within(ledger).getAllByRole('listitem')[0]).toHaveTextContent(
      'first'
    )
  )

  expect(first).toBeInTheDocument()
  expect(first).toHaveTextContent('Note from support: first')
})

describe('account actions (ADR-062)', () => {
  const mockAction = apiService.adminUserAction as jest.Mock
  const mockDelete = apiService.adminDeleteUser as jest.Mock

  beforeEach(() => {
    window.confirm = jest.fn(() => true)
    mockAction.mockResolvedValue(ok({}))
    mockDelete.mockResolvedValue(ok({}))
  })

  const accountRegion = () => screen.findByRole('region', { name: 'Account' })

  it('disables an active account after confirming, and reloads it', async () => {
    renderPage()
    const account = await accountRegion()
    expect(within(account).getByText('Active')).toBeInTheDocument()

    fireEvent.click(
      within(account).getByRole('button', { name: 'Disable account' })
    )

    await waitFor(() =>
      expect(mockAction).toHaveBeenCalledWith('u1', 'disable')
    )
    expect(window.confirm).toHaveBeenCalled()
    await waitFor(() => expect(mockGetUser).toHaveBeenCalledTimes(2))
  })

  it.each([
    { email: 'reader@example.com', target: 'reader@example.com' },
    { email: '', target: 'u1' },
  ])(
    'asks before disabling $target and respects cancellation',
    async ({ email, target }) => {
      mockGetUser.mockResolvedValue(ok(detail({ email })))
      window.confirm = jest.fn(() => false)
      renderPage()
      const account = await accountRegion()

      fireEvent.click(
        within(account).getByRole('button', { name: 'Disable account' })
      )

      expect(window.confirm).toHaveBeenCalledWith(
        `Disable ${target}? They are signed out and cannot sign in until enabled.`
      )
      expect(mockAction).not.toHaveBeenCalled()
    }
  )

  it('offers to enable a disabled account', async () => {
    mockGetUser.mockResolvedValue(ok(detail({ status: 'disabled' })))
    renderPage()
    const account = await accountRegion()
    expect(within(account).getByText('Disabled')).toBeInTheDocument()

    fireEvent.click(
      within(account).getByRole('button', { name: 'Enable account' })
    )

    await waitFor(() => expect(mockAction).toHaveBeenCalledWith('u1', 'enable'))
  })

  it('signs the user out everywhere and says so', async () => {
    renderPage()
    const account = await accountRegion()

    fireEvent.click(
      within(account).getByRole('button', { name: 'Sign out everywhere' })
    )

    await waitFor(() =>
      expect(mockAction).toHaveBeenCalledWith('u1', 'revoke-sessions')
    )
    expect(
      await within(account).findByText('Signed out on every device.')
    ).toBeInTheDocument()
  })

  describe.each([
    {
      provider: 'Clerk',
      id: 'local-clerk',
      email: 'reader@example.com',
      target: 'reader@example.com',
    },
    {
      provider: 'WeChat',
      id: 'local-wechat',
      email: '',
      target: 'local-wechat',
    },
  ])('deleting a $provider account', ({ id, email, target }) => {
    it.each([false, true])(
      'identifies the account and waits for confirmation (resetTrial=%s)',
      async (resetTrial) => {
        mockGetUser.mockResolvedValue(ok(detail({ id, email })))
        const confirm = jest
          .fn()
          .mockReturnValueOnce(false)
          .mockReturnValueOnce(true)
        window.confirm = confirm
        renderPage()
        const account = await accountRegion()
        const reset = within(account).getByRole('checkbox', {
          name: /Allow the trial again/,
        })
        expect(reset).not.toBeChecked()
        expect(
          within(account).getByText(/test accounts only/)
        ).toBeInTheDocument()
        if (resetTrial) fireEvent.click(reset)
        const deleteAccount = within(account).getByRole('button', {
          name: 'Delete account',
        })

        fireEvent.click(deleteAccount)

        expect(confirm).toHaveBeenCalledWith(
          `Permanently delete the account for ${target}? The account and its data will be deleted. The ledger will be preserved.`
        )
        expect(mockDelete).not.toHaveBeenCalled()

        fireEvent.click(deleteAccount)

        await waitFor(() =>
          expect(mockDelete).toHaveBeenCalledWith(id, { resetTrial })
        )
        await waitFor(() =>
          expect(mockPush).toHaveBeenCalledWith('/admin/users')
        )
      }
    )
  })

  it('shows why an action failed', async () => {
    mockAction.mockResolvedValue({
      success: false,
      error: 'An admin account cannot be disabled or deleted.',
    })
    renderPage()
    const account = await accountRegion()

    fireEvent.click(
      within(account).getByRole('button', { name: 'Disable account' })
    )

    expect(await within(account).findByRole('alert')).toHaveTextContent(
      'An admin account cannot be disabled or deleted.'
    )
  })
})

it('says when the ledger is empty', async () => {
  renderPage()
  const ledger = await screen.findByRole('region', { name: 'Ledger' })
  expect(
    await within(ledger).findByText('No credit transactions yet.')
  ).toBeInTheDocument()
})
