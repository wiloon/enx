import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsPage from '../page'
import { apiService } from '@/services/api'
import type { PreferencesData } from '@/types'

jest.mock('@/services/api', () => ({
  apiService: {
    getPreferences: jest.fn(),
    updatePreferences: jest.fn(),
    getMe: jest.fn(),
    deleteMyAccount: jest.fn(),
  },
}))

const mockLogout = jest.fn()
jest.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    logout: mockLogout,
  }),
}))

const api = apiService as jest.Mocked<typeof apiService>

const ack = { value: null, effective: false, editable: true }

const prefs = (
  aiWordFallback: PreferencesData['aiWordFallback']
): PreferencesData => ({
  aiWordFallback,
  aiWordFallbackNoticeAck: ack,
  onboardingCompleted: ack,
})

const subscriber = prefs({ value: null, effective: true, editable: true })
const topupOnly = prefs({ value: null, effective: false, editable: true })
const free = prefs({ value: null, effective: false, editable: false })

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  return render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>
  )
}

const aiSwitch = () =>
  screen.findByRole('switch', {
    name: 'Look up unknown words with AI automatically',
  })

beforeEach(() => {
  jest.resetAllMocks()
  api.getMe.mockResolvedValue({
    success: true,
    data: {
      id: 'u1',
      name: 'me',
      email: 'me@example.com',
      status: 'active',
      isAdmin: false,
      avatarUrl: '',
      createdAt: '2026-01-01T00:00:00Z',
      betaPrograms: [],
    },
  })
})

it('keeps Appearance hidden on the default release', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()

  expect(await aiSwitch()).toBeVisible()
  expect(screen.queryByText('Appearance')).toBeNull()
})

it('shows the switch on for a subscriber, whose default is on', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()

  const toggle = await aiSwitch()
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(toggle).toBeEnabled()
})

it('shows the switch off but usable for a top-up-only user', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: topupOnly })
  renderPage()

  const toggle = await aiSwitch()
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(toggle).toBeEnabled()
})

it('disables the switch and points a free user at billing', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: free })
  renderPage()

  const toggle = await aiSwitch()
  expect(toggle).toBeDisabled()
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(
    screen.getByRole('link', { name: 'Subscribe or buy credits' })
  ).toHaveAttribute('href', '/billing')
})

it('does not offer billing to a user who can already use AI', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()
  await aiSwitch()

  expect(
    screen.queryByRole('link', { name: /Subscribe or buy credits/ })
  ).toBeNull()
})

it('saves an explicit choice and shows what the server answers', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  api.updatePreferences.mockResolvedValue({
    success: true,
    data: prefs({ value: false, effective: false, editable: true }),
  })
  renderPage()

  fireEvent.click(await aiSwitch())

  await waitFor(() =>
    expect(api.updatePreferences).toHaveBeenCalledWith({
      aiWordFallback: false,
    })
  )
  await waitFor(async () =>
    expect(await aiSwitch()).toHaveAttribute('aria-checked', 'false')
  )
})

it('reverts and explains when saving fails', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  api.updatePreferences.mockResolvedValue({
    success: false,
    error: 'This setting is available with a subscription or a credit balance.',
  })
  renderPage()

  fireEvent.click(await aiSwitch())

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'available with a subscription or a credit balance'
  )
  expect(await aiSwitch()).toHaveAttribute('aria-checked', 'true')
})

it('reports a failure to load the settings', async () => {
  api.getPreferences.mockResolvedValue({
    success: false,
    error: 'Session expired',
  })
  renderPage()

  expect(await screen.findByText('Session expired')).toBeInTheDocument()
  expect(screen.queryByRole('switch')).toBeNull()
})

describe('deleting the account (ADR-062)', () => {
  beforeEach(() => {
    api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  })

  const emailBox = () => screen.findByLabelText('Type DELETE to confirm')
  const deleteButton = () =>
    screen.getByRole('button', { name: 'Delete my account' })

  it('says what is lost and what to do first', async () => {
    renderPage()
    await emailBox()

    expect(
      screen.getByText(/remaining trial, subscription and top-up credits/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/will not get trial credits or invite rewards/)
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/refund'
    )
    expect(screen.getByRole('link', { name: 'Billing' })).toHaveAttribute(
      'href',
      '/billing'
    )
  })

  it('is a single-line text field', async () => {
    renderPage()
    expect(await emailBox()).toHaveAttribute('type', 'text')
  })

  // A4 (CR LF around the word) is left out: a single-line input drops CR/LF.
  it.each([
    ['A1', 'DELETE', true],
    ['A2', ' DELETE ', true],
    ['A3', '\tDELETE\t', true],
    ['R1', 'delete', false],
    ['R2', '', false],
    ['R3', 'me@example.com', false],
  ])('button state for %s', async (_name, value, enabled) => {
    renderPage()
    const box = await emailBox()
    expect(deleteButton()).toBeDisabled()

    fireEvent.change(box, { target: { value } })
    if (enabled) {
      await waitFor(() => expect(deleteButton()).toBeEnabled())
    } else {
      expect(deleteButton()).toBeDisabled()
    }
  })

  // Built from code points so the file stays ASCII-only.
  it.each([
    ['R4', '\u00A0DELETE', 0, 0xa0],
    ['R5', '\uFEFFDELETE', 0, 0xfeff],
    ['R6', 'DELETE\u0085', 6, 0x85],
  ])('button stays disabled for %s', async (_name, value, idx, code) => {
    const cps = Array.from(value)
    expect(cps).toHaveLength(7)
    expect(cps[idx].codePointAt(0)).toBe(code)

    renderPage()
    const box = await emailBox()
    fireEvent.change(box, { target: { value } })
    expect(deleteButton()).toBeDisabled()
  })

  it('deletes the account and signs out', async () => {
    api.deleteMyAccount.mockResolvedValue({
      success: true,
      data: { success: true },
    })
    renderPage()
    const box = await emailBox()
    fireEvent.change(box, { target: { value: ' DELETE ' } })
    await waitFor(() => expect(deleteButton()).toBeEnabled())

    fireEvent.click(deleteButton())

    await waitFor(() =>
      expect(api.deleteMyAccount).toHaveBeenCalledWith(' DELETE ')
    )
    await waitFor(() => expect(mockLogout).toHaveBeenCalled())
  })

  it('shows why a deletion was refused and stays signed in', async () => {
    api.deleteMyAccount.mockResolvedValue({
      success: false,
      error:
        'Cancel your subscription on the Billing page before deleting your account.',
    })
    renderPage()
    const box = await emailBox()
    fireEvent.change(box, { target: { value: 'DELETE' } })
    await waitFor(() => expect(deleteButton()).toBeEnabled())

    fireEvent.click(deleteButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cancel your subscription on the Billing page'
    )
    expect(mockLogout).not.toHaveBeenCalled()
  })
})

describe('explanation language (ADR-129)', () => {
  const withLanguage = (language: string): PreferencesData => ({
    ...subscriber,
    explanationLanguage: {
      value: language,
      effective: language,
      editable: true,
    },
  })

  const dropdown = () =>
    screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Explanation language',
    })
  const shown = (select: HTMLSelectElement) =>
    select.selectedOptions[0]?.textContent

  it('shows the server value and saves a change', async () => {
    api.getPreferences.mockResolvedValue({
      success: true,
      data: withLanguage('zh-Hans'),
    })
    let answer: () => void = () => {}
    api.updatePreferences.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ success: true, data: withLanguage('en') })
      })
    )
    renderPage()
    const select = await dropdown()
    expect(shown(select)).toBe('Simplified Chinese')
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Simplified Chinese',
      'English',
    ])

    fireEvent.change(select, { target: { value: 'en' } })

    await waitFor(() =>
      expect(api.updatePreferences).toHaveBeenCalledWith({
        explanationLanguage: 'en',
      })
    )
    await waitFor(() => expect(select).toBeDisabled())
    expect(shown(select)).toBe('English')

    answer()
    await waitFor(() => expect(select).toBeEnabled())
    expect(shown(select)).toBe('English')
  })

  it('links the Explanations card to the help article', async () => {
    api.getPreferences.mockResolvedValue({
      success: true,
      data: withLanguage('en'),
    })
    renderPage()
    expect(
      await screen.findByRole('link', {
        name: 'How explanation languages work',
      })
    ).toHaveAttribute('href', '/help/explanation-language')
  })

  it('has the word list loaded again in the saved language', async () => {
    api.getPreferences.mockResolvedValue({
      success: true,
      data: withLanguage('zh-Hans'),
    })
    api.updatePreferences.mockResolvedValue({
      success: true,
      data: withLanguage('en'),
    })
    const client = new QueryClient()
    const listKey = ['word-list', 'all', 'recent', '']
    client.setQueryData(listKey, { pages: [], pageParams: [] })
    renderPage(client)

    fireEvent.change(await dropdown(), { target: { value: 'en' } })

    await waitFor(() =>
      expect(client.getQueryState(listKey)?.isInvalidated).toBe(true)
    )
  })

  it('goes back and says so when saving fails', async () => {
    api.getPreferences.mockResolvedValue({
      success: true,
      data: withLanguage('zh-Hans'),
    })
    api.updatePreferences.mockResolvedValue({
      success: false,
      error: 'HTTP 500',
    })
    renderPage()
    const select = await dropdown()

    fireEvent.change(select, { target: { value: 'en' } })

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't save the explanation language."
    )
    await waitFor(() => expect(select).toBeEnabled())
    expect(shown(select)).toBe('Simplified Chinese')
  })

  it('selects no language for a value it does not know, and writes nothing', async () => {
    api.getPreferences.mockResolvedValue({
      success: true,
      data: withLanguage('zh-Hant'),
    })
    renderPage()

    const select = await dropdown()

    expect(select.value).toBe('')
    expect(shown(select)).toBe('')
    expect(api.updatePreferences).not.toHaveBeenCalled()
  })

  it('is not shown when the server does not send the preference', async () => {
    api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
    renderPage()
    await aiSwitch()

    expect(screen.queryByRole('combobox')).toBeNull()
  })
})

it('tells the user only the word is sent, not the sentence', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()
  await aiSwitch()

  expect(
    screen.getByText(/Only the word itself is sent to an AI provider/)
  ).toBeInTheDocument()
})
