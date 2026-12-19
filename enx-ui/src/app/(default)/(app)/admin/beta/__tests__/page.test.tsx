import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AdminBetaPage from '../page'
import { apiService } from '@/services/api'
import type { BetaLink, BetaMember } from '@/types'
import type { AdminBetaProgram } from '@/types/adminBeta'

jest.mock('@/services/api', () => ({
  apiService: {
    adminListBetaPrograms: jest.fn(),
    adminCreateBetaProgram: jest.fn(),
    adminEndBetaProgram: jest.fn(),
    adminArchiveBetaProgram: jest.fn(),
    adminRestoreBetaProgram: jest.fn(),
    adminExtendBetaProgram: jest.fn(),
    adminListBetaLinks: jest.fn(),
    adminCreateBetaLink: jest.fn(),
    adminRevokeBetaLink: jest.fn(),
    adminListBetaMembers: jest.fn(),
    adminRemoveBetaMember: jest.fn(),
  },
}))

const api = apiService as unknown as Record<string, jest.Mock>

// The few interactions the page needs; `type` replaces the field's value.
const userEvent = {
  click: async (el: HTMLElement) => {
    await act(async () => {
      fireEvent.click(el)
    })
  },
  clear: async (el: HTMLElement) => {
    fireEvent.change(el, { target: { value: '' } })
  },
  type: async (el: HTMLElement, text: string) => {
    fireEvent.change(el, { target: { value: text } })
  },
}

const program: AdminBetaProgram = {
  id: 7,
  name: 'Spring beta',
  join_credits: 250,
  created_at: Date.UTC(2026, 10, 1),
  ended_at: null,
  ends_at: null,
}

const link: BetaLink = {
  id: 11,
  program_id: 7,
  token: 'tok-abc',
  state: 'claimable',
  max_claims: 20,
  claim_count: 3,
  allowed_email: '',
  expires_at: null,
  revoked_at: null,
  created_at: Date.UTC(2026, 10, 2),
}

const member: BetaMember = {
  id: 21,
  program_id: 7,
  user_id: 'u1',
  email: 'ann@example.com',
  credits_granted: 5000,
  started_at: Date.UTC(2026, 10, 3),
  ended_at: null,
  end_reason: '',
}

function ok<T>(data: T) {
  return { success: true, data: { success: true, ...data } }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <AdminBetaPage />
    </QueryClientProvider>
  )
}

let programs: AdminBetaProgram[]
let defaultJoinCredits: number | null
let links: BetaLink[]
let members: BetaMember[]

beforeEach(() => {
  jest.clearAllMocks()
  programs = [program]
  defaultJoinCredits = 1000
  links = [link]
  members = [member]
  api.adminListBetaPrograms.mockImplementation(async () =>
    ok({
      programs: [...programs],
      default_join_credits: defaultJoinCredits,
    })
  )
  api.adminListBetaLinks.mockImplementation(async () =>
    ok({ links: [...links] })
  )
  api.adminListBetaMembers.mockImplementation(async () =>
    ok({ members: [...members] })
  )
})

it('lists the program, its links and its members', async () => {
  renderPage()

  expect(await screen.findByText('Spring beta')).toBeInTheDocument()
  expect(await screen.findByText('3 / 20 claimed')).toBeInTheDocument()
  expect(screen.getByText('claimable')).toBeInTheDocument()
  expect(await screen.findByText('ann@example.com')).toBeInTheDocument()
  expect(screen.getByText(/5,000 credits/)).toBeInTheDocument()
})

it('creates a program and refreshes the list', async () => {
  api.adminCreateBetaProgram.mockImplementation(
    async (name: string, joinCredits: number) => {
      programs.push({ ...program, id: 8, name, join_credits: joinCredits })
      return ok({ program: programs[1] })
    }
  )
  renderPage()
  await screen.findByText('Spring beta')

  await userEvent.type(screen.getByLabelText('Program name'), 'Summer beta')
  await userEvent.click(screen.getByRole('button', { name: 'Create program' }))

  expect(api.adminCreateBetaProgram).toHaveBeenCalledWith(
    'Summer beta',
    1000,
    expect.any(Number),
    { kind: 'never' }
  )
  expect(await screen.findByText('Summer beta')).toBeInTheDocument()
})

const create = () => screen.getByRole('button', { name: 'Create program' })

// Renders the page and names the new program, ready for the field under test.
async function openCreateForm() {
  renderPage()
  await screen.findByText('Spring beta')
  await userEvent.type(screen.getByLabelText('Program name'), 'Summer beta')
}

describe('join credits field', () => {
  async function openForm(defaultCredits: number | null) {
    defaultJoinCredits = defaultCredits
    await openCreateForm()
    return screen.getByLabelText('Join credits') as HTMLInputElement
  }

  it('is prefilled with the default and sends an edited amount', async () => {
    api.adminCreateBetaProgram.mockResolvedValue(ok({ program }))
    const field = await openForm(1000)
    expect(field.value).toBe('1000')

    await userEvent.type(field, '750')
    await userEvent.click(create())

    expect(api.adminCreateBetaProgram).toHaveBeenCalledWith(
      'Summer beta',
      750,
      expect.any(Number),
      { kind: 'never' }
    )
  })

  it.each(['', '0', '5001', '1.5', '-3', 'abc'])(
    'disables submit for %j',
    async (value) => {
      const field = await openForm(1000)
      await userEvent.type(field, value)
      expect(create()).toBeDisabled()
    }
  )

  it.each(['1', '5000'])('allows the bound %s', async (value) => {
    const field = await openForm(1000)
    await userEvent.type(field, value)
    expect(create()).toBeEnabled()
  })

  it('starts empty without a default and needs a valid value', async () => {
    const field = await openForm(null)
    expect(field.value).toBe('')
    expect(create()).toBeDisabled()

    await userEvent.type(field, '300')
    expect(create()).toBeEnabled()
  })

  it("shows each program's stored join credits in the list", async () => {
    renderPage()
    const card = (await screen.findByText('Spring beta')).closest(
      '[data-program]'
    ) as HTMLElement
    expect(within(card).getByText(/250 join credits/)).toBeInTheDocument()
  })

  it('lists a program from an older API without join credits, not as zero', async () => {
    const { join_credits: _omitted, ...older } = program
    programs = [older]
    renderPage()
    const card = (await screen.findByText('Spring beta')).closest(
      '[data-program]'
    ) as HTMLElement
    expect(within(card).getByText(/Created/)).toBeInTheDocument()
    expect(within(card).queryByText(/join credits/)).toBeNull()
  })
})

describe('join credits expiry', () => {
  const expires = () => screen.getByLabelText('Expires') as HTMLSelectElement
  const daysField = () => screen.queryByLabelText('Days after joining')

  function pick(value: string) {
    fireEvent.change(expires(), { target: { value } })
  }

  it('defaults to Never with the days field hidden and sends never', async () => {
    api.adminCreateBetaProgram.mockResolvedValue(ok({ program }))
    await openCreateForm()
    expect(expires().value).toBe('never')
    expect(daysField()).toBeNull()

    await userEvent.click(create())

    expect(api.adminCreateBetaProgram).toHaveBeenCalledWith(
      'Summer beta',
      1000,
      expect.any(Number),
      { kind: 'never' }
    )
  })

  it('sends the days after joining when chosen', async () => {
    api.adminCreateBetaProgram.mockResolvedValue(ok({ program }))
    await openCreateForm()
    pick('days')
    await userEvent.type(daysField() as HTMLElement, '30')
    await userEvent.click(create())

    expect(api.adminCreateBetaProgram).toHaveBeenCalledWith(
      'Summer beta',
      1000,
      expect.any(Number),
      { kind: 'days', days: 30 }
    )
  })

  it.each(['', '0', '366'])(
    'disables submit and sends nothing for %j days',
    async (value) => {
      await openCreateForm()
      pick('days')
      await userEvent.type(daysField() as HTMLElement, value)
      expect(create()).toBeDisabled()
      fireEvent.submit(create().closest('form') as HTMLFormElement)
      expect(api.adminCreateBetaProgram).not.toHaveBeenCalled()
    }
  )

  it('lists each program with its expiry', async () => {
    programs = [
      { ...program, id: 1, name: 'A', join_credits_expiry: { kind: 'never' } },
      {
        ...program,
        id: 2,
        name: 'B',
        join_credits_expiry: { kind: 'days', days: 1 },
      },
      {
        ...program,
        id: 3,
        name: 'C',
        join_credits_expiry: { kind: 'days', days: 30 },
      },
      { ...program, id: 4, name: 'D' },
    ]
    renderPage()
    const text = async (name: string) =>
      ((await screen.findByText(name)).closest('[data-program]') as HTMLElement)
        .textContent
    expect(await text('A')).toContain('Never expires')
    expect(await text('B')).toContain('Expires 1 day after joining')
    expect(await text('C')).toContain('Expires 30 days after joining')
    expect(await text('D')).toContain('Never expires')
  })
})

describe('end date field', () => {
  // Noon on 15 June 2026 in the test time zone (jest.config.js sets TZ).
  const setClock = (y: number, m: number, d: number) =>
    jest.useFakeTimers({
      now: new Date(y, m, d, 12),
      advanceTimers: true,
    })
  const field = () => screen.getByLabelText('End date') as HTMLInputElement
  const openForm = openCreateForm

  afterEach(() => jest.useRealTimers())

  it('defaults to the same day next month', async () => {
    setClock(2026, 5, 15)
    await openForm()
    expect(field().value).toBe('2026-07-15')
    expect(create()).toBeEnabled()
  })

  it('clamps the default to the last day of next month', async () => {
    setClock(2027, 0, 31)
    await openForm()
    expect(field().value).toBe('2027-02-28')
  })

  it('clamps to 29 February in a leap year', async () => {
    setClock(2028, 0, 31)
    await openForm()
    expect(field().value).toBe('2028-02-29')
  })

  it('rolls December into January of the next year', async () => {
    setClock(2026, 11, 31)
    await openForm()
    expect(field().value).toBe('2027-01-31')
  })

  it.each(['2026-06-15', '2027-06-15'])('accepts %s', async (value) => {
    setClock(2026, 5, 15)
    await openForm()
    await userEvent.type(field(), value)
    expect(create()).toBeEnabled()
  })

  it.each(['2026-06-14', '2027-06-16', '', 'not a date', '2026-02-30'])(
    'disables submit for %j and sends nothing',
    async (value) => {
      setClock(2026, 5, 15)
      await openForm()
      await userEvent.type(field(), value)
      expect(create()).toBeDisabled()
      fireEvent.submit(create().closest('form') as HTMLFormElement)
      expect(api.adminCreateBetaProgram).not.toHaveBeenCalled()
    }
  )

  it('sends the end of the chosen day in local time, then restores the default', async () => {
    setClock(2026, 5, 15)
    api.adminCreateBetaProgram.mockResolvedValue(ok({ program }))
    await openForm()
    await userEvent.type(field(), '2026-08-20')
    await userEvent.click(create())

    expect(api.adminCreateBetaProgram).toHaveBeenCalledWith(
      'Summer beta',
      1000,
      new Date(2026, 7, 20, 23, 59, 59, 999).getTime(),
      { kind: 'never' }
    )
    await waitFor(() => expect(field().value).toBe('2026-07-15'))
  })

  it('revalidates on submit when the form stayed open past midnight', async () => {
    setClock(2026, 5, 15)
    await openForm()
    await userEvent.type(field(), '2026-06-15')
    expect(create()).toBeEnabled()

    // Midnight passes with no rerender: the page still holds the old range.
    jest.setSystemTime(new Date(2026, 5, 16, 0, 1))
    fireEvent.submit(create().closest('form') as HTMLFormElement)

    expect(api.adminCreateBetaProgram).not.toHaveBeenCalled()
  })
})

describe('program card end date and status', () => {
  const card = async (name: string) =>
    (await screen.findByText(name)).closest('[data-program]') as HTMLElement
  const day = (y: number, m: number, d: number) =>
    new Date(y, m, d, 12).getTime()

  it('shows a running program with its end date', async () => {
    programs = [{ ...program, ends_at: day(2026, 11, 20) }]
    renderPage()
    const c = within(await card('Spring beta'))
    expect(c.getByText(/Running/)).toBeInTheDocument()
    expect(
      c.getByText(
        new RegExp(`Ends ${new Date(day(2026, 11, 20)).toLocaleDateString()}`)
      )
    ).toBeInTheDocument()
  })

  it('shows a manually ended program with its scheduled and actual end', async () => {
    programs = [
      {
        ...program,
        ends_at: day(2026, 11, 20),
        ended_at: day(2026, 10, 9),
      },
    ]
    renderPage()
    const text = (await card('Spring beta')).textContent ?? ''
    expect(text).toContain(
      `Ended ${new Date(day(2026, 10, 9)).toLocaleDateString()}`
    )
    expect(text).toContain(
      `Ends ${new Date(day(2026, 11, 20)).toLocaleDateString()}`
    )
    expect(text).not.toContain('Running')
  })

  it('shows no end date for a legacy program without one', async () => {
    programs = [{ ...program, ends_at: null }]
    renderPage()
    const text = (await card('Spring beta')).textContent ?? ''
    expect(text).not.toMatch(/Ends /)
  })
})

describe('extending a program', () => {
  // Noon on 15 June 2026; the program ends at the end of 1 July.
  const endsAt = new Date(2026, 6, 1, 23, 59, 59, 999).getTime()
  const field = () => screen.getByLabelText('New end date') as HTMLInputElement
  const save = () => screen.getByRole('button', { name: 'Save end date' })

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 5, 15, 12), advanceTimers: true })
    programs = [{ ...program, ends_at: endsAt }]
  })
  afterEach(() => jest.useRealTimers())

  async function openExtend() {
    renderPage()
    await screen.findByText('Spring beta')
    await userEvent.click(screen.getByRole('button', { name: 'Extend' }))
  }

  it('sends the end of the picked day and refreshes the list', async () => {
    const newEnd = new Date(2026, 7, 20, 23, 59, 59, 999).getTime()
    api.adminExtendBetaProgram.mockImplementation(async () => {
      programs = [{ ...program, ends_at: newEnd }]
      return ok({ program: programs[0] })
    })
    await openExtend()
    await userEvent.type(field(), '2026-08-20')
    await userEvent.click(save())

    expect(api.adminExtendBetaProgram).toHaveBeenCalledWith(7, newEnd)
    expect(
      await screen.findByText(
        new RegExp(`Ends ${new Date(newEnd).toLocaleDateString()}`)
      )
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('New end date')).not.toBeInTheDocument()
  })

  it.each(['2026-07-01', '2026-06-20', '2027-06-16', '', 'not a date'])(
    'sends nothing for %j',
    async (value) => {
      await openExtend()
      await userEvent.type(field(), value)
      expect(save()).toBeDisabled()
      fireEvent.submit(field().closest('form') as HTMLFormElement)
      expect(api.adminExtendBetaProgram).not.toHaveBeenCalled()
    }
  )

  it('accepts a day 365 days from today', async () => {
    api.adminExtendBetaProgram.mockResolvedValue(ok({ program }))
    await openExtend()
    await userEvent.type(field(), '2027-06-15')
    await userEvent.click(save())
    expect(api.adminExtendBetaProgram).toHaveBeenCalledWith(
      7,
      new Date(2027, 5, 15, 23, 59, 59, 999).getTime()
    )
  })

  it('revalidates on submit when the card stayed open past its end', async () => {
    await openExtend()
    await userEvent.type(field(), '2026-08-20')
    jest.setSystemTime(new Date(2026, 6, 2, 0, 1))
    fireEvent.submit(field().closest('form') as HTMLFormElement)
    expect(api.adminExtendBetaProgram).not.toHaveBeenCalled()
  })

  it('shows an API error inline on the card', async () => {
    api.adminExtendBetaProgram.mockResolvedValue({
      success: false,
      error: 'program already ended',
    })
    await openExtend()
    await userEvent.type(field(), '2026-08-20')
    await userEvent.click(save())
    const c = (await screen.findByText('Spring beta')).closest(
      '[data-program]'
    ) as HTMLElement
    expect(await within(c).findByRole('alert')).toHaveTextContent(
      'program already ended'
    )
  })

  it('cancel closes the form without calling the API', async () => {
    await openExtend()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('New end date')).not.toBeInTheDocument()
    expect(api.adminExtendBetaProgram).not.toHaveBeenCalled()
  })

  it.each([
    ['an ended program', { ended_at: endsAt - 1000 }],
    [
      'a program past its end date',
      { ends_at: new Date(2026, 5, 14).getTime() },
    ],
    ['a program without an end date', { ends_at: null }],
  ])('offers no Extend on %s', async (_name, patch) => {
    programs = [{ ...program, ends_at: endsAt, ...patch }]
    renderPage()
    await screen.findByText('Spring beta')
    expect(
      screen.queryByRole('button', { name: 'Extend' })
    ).not.toBeInTheDocument()
  })
})

describe('create link', () => {
  async function open() {
    renderPage()
    const card = (await screen.findByText('Spring beta')).closest(
      '[data-program]'
    ) as HTMLElement
    await screen.findByText('3 / 20 claimed')
    return within(card)
  }

  it('sends only max_claims when the optional fields are empty', async () => {
    api.adminCreateBetaLink.mockResolvedValue(ok({ link }))
    const card = await open()

    await userEvent.clear(card.getByLabelText('Claim limit'))
    await userEvent.type(card.getByLabelText('Claim limit'), '5')
    await userEvent.click(card.getByRole('button', { name: 'Create link' }))

    await waitFor(() =>
      expect(api.adminCreateBetaLink).toHaveBeenCalledWith(7, {
        max_claims: 5,
      })
    )
  })

  it('sends the allowed email and the expiry in milliseconds', async () => {
    api.adminCreateBetaLink.mockResolvedValue(ok({ link }))
    const card = await open()

    await userEvent.type(
      card.getByLabelText('Allowed email (optional)'),
      'bob@example.com'
    )
    await userEvent.type(
      card.getByLabelText('Expires at (optional)'),
      '2027-01-02T03:04'
    )
    await userEvent.click(card.getByRole('button', { name: 'Create link' }))

    await waitFor(() =>
      expect(api.adminCreateBetaLink).toHaveBeenCalledWith(7, {
        max_claims: 1,
        allowed_email: 'bob@example.com',
        expires_at: new Date('2027-01-02T03:04').getTime(),
      })
    )
  })

  it.each(['0', '1001'])('rejects a claim limit of %s', async (value) => {
    const card = await open()

    await userEvent.clear(card.getByLabelText('Claim limit'))
    await userEvent.type(card.getByLabelText('Claim limit'), value)
    await userEvent.click(card.getByRole('button', { name: 'Create link' }))

    expect(api.adminCreateBetaLink).not.toHaveBeenCalled()
    expect(card.getByRole('alert')).toHaveTextContent('between 1 and 1000')
  })

  it('accepts the bounds 1 and 1000', async () => {
    api.adminCreateBetaLink.mockResolvedValue(ok({ link }))
    const card = await open()

    await userEvent.clear(card.getByLabelText('Claim limit'))
    await userEvent.type(card.getByLabelText('Claim limit'), '1000')
    await userEvent.click(card.getByRole('button', { name: 'Create link' }))

    await waitFor(() =>
      expect(api.adminCreateBetaLink).toHaveBeenCalledWith(7, {
        max_claims: 1000,
      })
    )
  })

  it('refreshes the links after creating', async () => {
    api.adminCreateBetaLink.mockImplementation(async () => {
      links.push({
        ...link,
        id: 12,
        token: 'tok-new',
        max_claims: 1,
        claim_count: 0,
      })
      return ok({ link: links[1] })
    })
    const card = await open()

    await userEvent.click(card.getByRole('button', { name: 'Create link' }))

    expect(await card.findByText('0 / 1 claimed')).toBeInTheDocument()
  })
})

it('copies the full invite link from the current origin', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  renderPage()
  await screen.findByText('3 / 20 claimed')

  await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))

  expect(await screen.findByText('Copied')).toBeInTheDocument()
  expect(writeText).toHaveBeenCalledWith(
    `${window.location.origin}/join/tok-abc`
  )
})

it('shows the invite URL, and an error when the copy fails', async () => {
  const writeText = jest.fn().mockRejectedValue(new Error('denied'))
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  renderPage()
  expect(
    await screen.findByText(`${window.location.origin}/join/tok-abc`)
  ).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy')
  expect(screen.queryByText('Copied')).not.toBeInTheDocument()
})

it('shows the allowed email and the expiry of a link', async () => {
  links[0] = {
    ...link,
    allowed_email: 'bob@example.com',
    expires_at: Date.UTC(2027, 0, 2),
  }
  renderPage()

  expect(await screen.findByText('Only bob@example.com')).toBeInTheDocument()
  expect(screen.getByText(/^Expires \d/)).toBeInTheDocument()
})

it('revokes a link and refreshes its state', async () => {
  api.adminRevokeBetaLink.mockImplementation(async () => {
    links[0] = { ...link, state: 'revoked', revoked_at: 1 }
    return ok({ link: links[0] })
  })
  renderPage()
  await screen.findByText('3 / 20 claimed')

  await userEvent.click(screen.getByRole('button', { name: 'Revoke' }))

  expect(api.adminRevokeBetaLink).toHaveBeenCalledWith(11)
  expect(await screen.findByText('revoked')).toBeInTheDocument()
})

describe('ending a program', () => {
  it('cancel leaves the program and the API untouched', async () => {
    renderPage()
    await screen.findByText('Spring beta')

    await userEvent.click(screen.getByRole('button', { name: 'End program' }))
    const dialog = screen.getByRole('alertdialog', {
      name: 'End Spring beta',
    })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Cancel' })
    )

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(api.adminEndBetaProgram).not.toHaveBeenCalled()
  })

  it('confirm ends the program and refreshes the list', async () => {
    api.adminEndBetaProgram.mockImplementation(async () => {
      programs[0] = { ...program, ended_at: Date.UTC(2026, 10, 9) }
      links[0] = { ...link, state: 'revoked', revoked_at: 1 }
      members[0] = { ...member, ended_at: 1, end_reason: 'removed' }
      return ok({ program: programs[0] })
    })
    renderPage()
    await screen.findByText('Spring beta')

    await userEvent.click(screen.getByRole('button', { name: 'End program' }))
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm end',
      })
    )

    expect(api.adminEndBetaProgram).toHaveBeenCalledWith(7)
    expect(await screen.findByText('revoked')).toBeInTheDocument()
    expect(await screen.findByText(/removed/)).toBeInTheDocument()
    expect(screen.getAllByText(/Ended /).length).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: 'End program' })
    ).not.toBeInTheDocument()
  })
})

describe('removing a member', () => {
  it('cancel leaves the member and the API untouched', async () => {
    renderPage()
    await screen.findByText('ann@example.com')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    const dialog = screen.getByRole('alertdialog', {
      name: 'Remove ann@example.com',
    })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Cancel' })
    )

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(api.adminRemoveBetaMember).not.toHaveBeenCalled()
  })

  it('confirm removes the member and refreshes the list', async () => {
    api.adminRemoveBetaMember.mockImplementation(async () => {
      members[0] = {
        ...member,
        ended_at: Date.UTC(2026, 10, 9),
        end_reason: 'removed',
      }
      return { success: true, data: { success: true } }
    })
    renderPage()
    await screen.findByText('ann@example.com')

    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm remove',
      })
    )

    expect(api.adminRemoveBetaMember).toHaveBeenCalledWith(21)
    expect(await screen.findByText(/removed/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Remove' })
    ).not.toBeInTheDocument()
  })
})

const endedProgram = { ...program, ended_at: 1, archived_at: null }
const archivedProgram = { ...endedProgram, archived_at: 2 }
const view = (name: string) =>
  userEvent.click(screen.getByRole('button', { name, exact: true }))

it('filters supported programs and keeps archived history read-only', async () => {
  programs = [
    { ...program, archived_at: null, name: 'Running beta', id: 8 },
    endedProgram,
    { ...archivedProgram, name: 'Archived beta', id: 9 },
    { ...program, name: 'Legacy beta', id: 10 },
    { ...endedProgram, name: 'Scheduled beta', id: 11, ends_at: 1 },
    {
      ...endedProgram,
      name: 'Legacy ended beta',
      id: 12,
      archived_at: undefined,
    },
  ]
  renderPage()
  expect(await screen.findByText('Running beta')).toBeInTheDocument()
  expect(screen.getByText('Legacy beta')).toBeInTheDocument()
  expect(screen.getByText('Legacy ended beta')).toBeInTheDocument()
  expect(
    screen.getAllByRole('button', { name: 'Archive', exact: true })
  ).toHaveLength(2)
  expect(screen.getAllByRole('button', { name: 'End program' })).toHaveLength(2)
  expect(screen.queryByText('Archived beta')).not.toBeInTheDocument()
  await view('Archived')
  expect(await screen.findByText('Archived beta')).toBeInTheDocument()
  expect(screen.queryByText('Spring beta')).not.toBeInTheDocument()
  expect(
    screen.getByText(/Archived .*Ended|Ended .*Archived/)
  ).toBeInTheDocument()
  expect(await screen.findByText('3 / 20 claimed')).toBeInTheDocument()
  expect(await screen.findByText('ann@example.com')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled()
  for (const name of [
    'End program',
    'Extend',
    'Create link',
    'Revoke',
    'Remove',
  ]) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
})

it.each([
  [
    'Archive',
    'adminArchiveBetaProgram',
    'Unarchived',
    'Archived',
    endedProgram,
    archivedProgram,
    'Restore',
  ],
  [
    'Restore',
    'adminRestoreBetaProgram',
    'Archived',
    'Unarchived',
    archivedProgram,
    endedProgram,
    'Archive',
  ],
] as const)(
  'keeps %s pending across view changes and reconciliation',
  async (action, method, source, destination, initial, updated, reverse) => {
    programs = [initial, { ...program, id: 8, name: 'Other beta' }]
    let settle!: (result: unknown) => void
    api[method].mockReturnValueOnce(
      new Promise((resolve) => {
        settle = resolve
      })
    )
    renderPage()
    await screen.findByText('Other beta')
    await view(source)
    await view(action)
    await view(destination)
    await view(source)
    expect(screen.getByRole('button', { name: action })).toBeDisabled()
    await view(action)
    expect(api[method]).toHaveBeenCalledTimes(1)
    expect(api[method]).toHaveBeenCalledWith(7)
    let reconcile!: (result: unknown) => void
    api.adminListBetaPrograms.mockReturnValueOnce(
      new Promise((resolve) => {
        reconcile = resolve
      })
    )
    await act(async () => settle(ok({ program: updated })))
    await waitFor(() =>
      expect(screen.queryByText('Spring beta')).not.toBeInTheDocument()
    )
    await view(destination)
    expect(await screen.findByText('Spring beta')).toBeInTheDocument()
    expect(screen.getByText(/Ended /)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: reverse })).toBeDisabled()
    await act(async () =>
      reconcile(
        ok({ programs: [updated, programs[1]], default_join_credits: 1000 })
      )
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: reverse })).toBeEnabled()
    )
  }
)

it('retains a failed archive error across view changes and allows retry', async () => {
  programs = [endedProgram]
  let reject!: (error: Error) => void
  api.adminArchiveBetaProgram.mockReturnValueOnce(
    new Promise((_resolve, fail) => {
      reject = fail
    })
  )
  renderPage()
  await screen.findByText('Spring beta')
  await view('Archive')
  await view('Archived')
  await act(async () => reject(new Error('Archive failed')))
  await view('Unarchived')
  expect(await screen.findByRole('alert')).toHaveTextContent('Archive failed')
  expect(screen.getByText('Spring beta')).toBeInTheDocument()
  api.adminArchiveBetaProgram.mockImplementationOnce(async () => {
    programs = [archivedProgram]
    return ok({ program: archivedProgram })
  })
  await view('Archive')
  await waitFor(() =>
    expect(screen.queryByText('Spring beta')).not.toBeInTheDocument()
  )
  expect(api.adminArchiveBetaProgram).toHaveBeenCalledTimes(2)
  await view('Archived')
  expect(await screen.findByText('Spring beta')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
