import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AdminUsersPage from '../page'
import { apiService } from '@/services/api'
import { adminUserSummary as summary } from '@/test-utils/adminUserSummary'
import type { AdminUserListRow } from '@/types'

jest.mock('@/services/api', () => ({
  apiService: {
    adminListUsers: jest.fn(),
  },
}))

const mockList = apiService.adminListUsers as jest.Mock

function page(users: AdminUserListRow[], total = users.length) {
  return { success: true, data: { success: true, users, total } }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <AdminUsersPage />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  jest.clearAllMocks()
})

it.each([
  ['Clerk', 'user_2p1DzzFfjQHgPx24zMsCo3v5YzJ'],
  ['Logto', '4xjdtcpx7k2m'],
])('copies the full %s Login User ID', async (_provider, loginUserId) => {
  const writeText = jest.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
  mockList.mockResolvedValue(page([{ ...summary(), loginUserId }]))
  renderPage()

  expect(
    await screen.findByRole('columnheader', { name: 'Login User ID' })
  ).toBeInTheDocument()
  expect(screen.getByText(loginUserId)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Copy login user ID' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(loginUserId))
})

it.each([
  [
    'a Logto WeChat registration',
    { loginUserId: '4xjdtcpx7k2m', registrationMethod: 'wechat' },
    'WeChat',
  ],
  [
    'a Clerk row without the field',
    { loginUserId: 'user_2p1DzzFfjQHgPx24zMsCo3v5YzJ' },
    '—',
  ],
  ['a reserved Google method', { registrationMethod: 'google' }, 'Google'],
  ['a reserved GitHub method', { registrationMethod: 'github' }, 'GitHub'],
  ['a reserved Email method', { registrationMethod: 'email' }, 'Email'],
  ['an unknown method', { registrationMethod: 'phone' }, '—'],
  ['an inherited object key', { registrationMethod: 'constructor' }, '—'],
  ['the prototype key', { registrationMethod: '__proto__' }, '—'],
] as const)(
  'shows the registration method for %s',
  async (_case, fields, label) => {
    mockList.mockResolvedValue(page([{ ...summary(), ...fields }]))
    renderPage()

    const columns = await screen.findAllByRole('columnheader')
    const methodColumn = columns.findIndex(
      (column) => column.textContent === 'Registration method'
    )
    const row = screen.getByRole('row', { name: /reader@example\.com/ })
    expect(within(row).getAllByRole('cell')[methodColumn]).toHaveTextContent(
      new RegExp(`^${label}$`)
    )
  }
)

it('shows the synced WeChat nickname in the Display name column', async () => {
  mockList.mockResolvedValue(
    page([
      {
        ...summary({ email: '', name: '小猫读书' }),
        loginUserId: '4xjdtcpx7k2m',
      },
    ])
  )
  renderPage()

  const columns = await screen.findAllByRole('columnheader')
  const row = screen.getByRole('row', { name: /4xjdtcpx7k2m/ })
  const nameColumn = columns.findIndex(
    (column) => column.textContent === 'Display name'
  )
  expect(within(row).getAllByRole('cell')[nameColumn]).toHaveTextContent(
    '小猫读书'
  )
})

it.each([
  ['an older API response', {}],
  ['a blank Login User ID', { loginUserId: '' }],
])(
  'shows empty identity cells without a copy button for %s',
  async (_case, rowFields) => {
    mockList.mockResolvedValue(
      page([{ ...summary({ email: '', name: '' }), ...rowFields }])
    )
    renderPage()

    const table = await screen.findByRole('table')
    const [, row] = within(table).getAllByRole('row')
    const identityCells = within(row).getAllByRole('cell').slice(0, 3)
    expect(identityCells.map((cell) => cell.textContent)).toEqual([
      '—',
      '—',
      '—',
    ])
    expect(
      within(row).queryByRole('button', { name: 'Copy login user ID' })
    ).not.toBeInTheDocument()
  }
)

it('links to the ENX Account ID even when all identity columns are empty', async () => {
  mockList.mockResolvedValue(page([summary({ email: '', name: '' })]))
  renderPage()

  const link = await screen.findByRole('link', { name: 'View details for u1' })
  expect(link).toHaveAttribute('href', '/admin/users/u1')
})

it('lists users newest first, each linking to its detail page', async () => {
  mockList.mockResolvedValue(page([summary()]))

  renderPage()

  const link = await screen.findByRole('link', { name: 'View details for u1' })
  expect(link).toHaveAttribute('href', '/admin/users/u1')
  const row = link.closest('tr')!
  expect(within(row).getByText('reader@example.com')).toBeInTheDocument()
  expect(within(row).getByText('500')).toBeInTheDocument()
  expect(within(row).getByText('pro · active')).toBeInTheDocument()
  expect(screen.getByText('1 user')).toBeInTheDocument()
  expect(mockList).toHaveBeenCalledWith({
    q: '',
    sort: 'created',
    limit: 50,
    offset: 0,
  })
})

it('shows where the credits came from and when the user last signed in', async () => {
  mockList.mockResolvedValue(
    page([
      summary({
        totals: {
          paid: 900,
          gifted: 25,
          trial: 100,
          consumed: 480,
          clawedBack: 0,
        },
      }),
    ])
  )
  renderPage()

  const row = await screen.findByRole('row', { name: /reader@example\.com/ })
  expect(within(row).getByText('900')).toBeInTheDocument()
  expect(within(row).getByText('25')).toBeInTheDocument()
  expect(within(row).getByText('480')).toBeInTheDocument()
  expect(within(row).getByText('2026-10-15')).toBeInTheDocument()
})

// ADR-049 Decision 3 and 6: a clawback or an admin deduction can leave the
// top-up pool below zero; the admin should spot those at a glance.
it('flags a negative balance and a past refund clawback', async () => {
  mockList.mockResolvedValue(
    page([
      summary({
        balances: {
          subscription: 0,
          topup: -30,
          trial: 0,
          trialExpiresAt: null,
          total: -30,
        },
        hadClawback: true,
      }),
    ])
  )
  renderPage()

  const row = await screen.findByRole('row', { name: /reader@example\.com/ })
  expect(within(row).getByText('-30')).toBeInTheDocument()
  expect(within(row).getByText('Negative balance')).toBeInTheDocument()
  expect(within(row).getByText('Refunded')).toBeInTheDocument()
})

it('does not flag a user with a positive balance and no refund', async () => {
  mockList.mockResolvedValue(page([summary()]))
  renderPage()

  await screen.findByText('1 user')
  expect(screen.queryByText('Negative balance')).not.toBeInTheDocument()
  expect(screen.queryByText('Refunded')).not.toBeInTheDocument()
})

it.each([
  ['email', 'reader@example.com'],
  ['ENX Account ID', '05afb39c-a6fd-4759-89ca-67ad51a137cc'],
  ['Login User ID', 'user_2p1DzzFfjQHgPx24zMsCo3v5YzJ'],
])('searches by %s from the first page', async (_kind, q) => {
  mockList.mockResolvedValue(page([summary()], 120))
  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 50 })
    )
  )
  fireEvent.change(
    screen.getByRole('searchbox', { name: 'Search by email or full ID' }),
    {
      target: { value: q },
    }
  )
  fireEvent.submit(screen.getByRole('search'))

  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith({
      q,
      sort: 'created',
      limit: 50,
      offset: 0,
    })
  )
})

it.each([
  ['Last sign-in', 'last_login'],
  ['Balance', 'balance'],
])('sorts by %s', async (label, sort) => {
  mockList.mockResolvedValue(page([summary()]))
  renderPage()
  await screen.findByText('1 user')

  fireEvent.change(screen.getByLabelText('Sort by'), {
    target: { value: sort },
  })

  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort, offset: 0 })
    )
  )
  expect(
    (screen.getByRole('option', { name: label }) as HTMLOptionElement).selected
  ).toBe(true)
})

it('pages through the list fifty at a time', async () => {
  mockList.mockResolvedValue(page([summary()], 120))
  renderPage()
  await screen.findByText('120 users')
  expect(screen.getByText('1–50 of 120')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await waitFor(() =>
    expect(mockList).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 50 })
    )
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  await screen.findByText('101–120 of 120')
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
})

it('says so when no user matches', async () => {
  mockList.mockResolvedValue(page([]))
  renderPage()
  expect(await screen.findByText('No users match.')).toBeInTheDocument()
})

it('shows the API error', async () => {
  mockList.mockResolvedValue({ success: false, error: 'admin access required' })
  renderPage()
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'admin access required'
  )
})
