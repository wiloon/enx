import '@/test-utils/catalogLabels'
import { withServerEnv } from '@/test/serverEnv'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import SettingsLayout from '../layout'
import SettingsPage from '../page'
import SaveExplanationLanguage from '../../lookup/SaveExplanationLanguage'
import { renderWithIntl } from '@/test-utils/intl'
import type { UiLanguage } from '@/lib/uiLanguage'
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

jest.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'zh' }) }),
}))
jest.mock('next-intl/server', () =>
  jest.requireActual('@/test-utils/serverIntl')
)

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
  }),
  locale: UiLanguage = 'en',
  page: React.ReactNode = <SettingsPage />
) {
  return renderWithIntl(
    <QueryClientProvider client={client}>{page}</QueryClientProvider>,
    locale
  )
}

const aiSwitch = () =>
  screen.findByRole('switch', {
    name: 'Look up unknown words with AI automatically',
  })

afterEach(() => setRuntimeEnv({}))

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

it('uses the English Settings heading under a Chinese provider', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage(undefined, 'zh')

  expect(
    screen.getByRole('heading', { name: 'Account Preferences' })
  ).toBeInTheDocument()
  expect(await aiSwitch()).toBeVisible()
})

describe('China Settings', () => {
  withServerEnv({
    EDITION: 'cn',
    AUTH_PROVIDER: 'logto',
    UI_LANGUAGES: 'en,zh',
  })

  it('keeps the English Settings heading and shows the Chinese deletion card', async () => {
    setRuntimeEnv({ EDITION: 'cn' })
    api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
    renderPage(
      undefined,
      'en',
      await SettingsLayout({ children: <SettingsPage /> })
    )

    expect(screen.getByText('注销账号')).toBeVisible()
    expect(screen.getByText(/同一微信/)).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Account Preferences' })
    ).toBeInTheDocument()
    expect(await aiSwitch()).toBeVisible()
  })
})

it('shows locked Light appearance on the default release', async () => {
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()

  expect(await aiSwitch()).toBeVisible()
  expect(screen.getByText('Appearance')).toBeVisible()
  expect(
    screen.getByText('Theme switching is unavailable in this release.')
  ).toBeVisible()
  expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
  for (const choice of screen.getAllByRole('radio')) {
    expect(choice).toBeDisabled()
  }
})

it('keeps Appearance selectable when switching is enabled', async () => {
  setRuntimeEnv({ ENX_THEME_SWITCH_ENABLED: 'true' })
  api.getPreferences.mockResolvedValue({ success: true, data: subscriber })
  renderPage()
  expect(await aiSwitch()).toBeVisible()
  expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()
  for (const choice of screen.getAllByRole('radio')) {
    expect(choice).toBeEnabled()
  }
  expect(
    screen.queryByText('Theme switching is unavailable in this release.')
  ).toBeNull()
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

it('keeps payment actions unavailable for a China free user', async () => {
  setRuntimeEnv({ EDITION: 'cn' })
  api.getPreferences.mockResolvedValue({ success: true, data: free })
  renderPage()
  expect(await aiSwitch()).toBeDisabled()
  expect(
    screen.queryByRole('link', { name: 'Subscribe or buy credits' })
  ).toBeNull()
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

  it.each([
    [
      'global',
      409,
      'subscription_active',
      'Cancel your subscription on the Billing page before deleting your account.',
    ],
    ['cn', 503, 'not_configured', 'Account management is not configured.'],
  ] as const)(
    'shows why a %s deletion was refused and stays signed in',
    async (edition, status, code, error) => {
      setRuntimeEnv({ EDITION: edition })
      api.deleteMyAccount.mockResolvedValue({
        success: false,
        status,
        code,
        error,
      })
      renderPage()
      const box = await emailBox()
      fireEvent.change(box, { target: { value: 'DELETE' } })
      await waitFor(() => expect(deleteButton()).toBeEnabled())

      fireEvent.click(deleteButton())

      expect(await screen.findByRole('alert')).toHaveTextContent(error)
      expect(mockLogout).not.toHaveBeenCalled()
    }
  )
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

  const switchLabel = 'Show explanation language switches'
  const languageSwitch = () =>
    screen.findByRole('switch', { name: switchLabel })
  const withSwitch = (
    value: boolean | null,
    editable = true
  ): PreferencesData => ({
    ...withLanguage('zh-Hans'),
    explanationLanguageSwitch: { value, effective: value ?? true, editable },
  })

  it.each([
    [null, true, 'true'],
    [false, false, 'false'],
  ])(
    'shows the effective switch value for %s and respects editable=%s',
    async (value, editable, checked) => {
      api.getPreferences.mockResolvedValue({
        success: true,
        data: withSwitch(value, editable),
      })
      renderPage()

      const toggle = await languageSwitch()
      expect(toggle).toHaveAttribute('aria-checked', checked)
      expect(toggle).toHaveProperty('disabled', !editable)
      expect(await dropdown()).toBeEnabled()
      expect(api.updatePreferences).not.toHaveBeenCalled()
    }
  )

  it('sends only the switch choice and settles on the confirmed value', async () => {
    const initial = withSwitch(null)
    api.getPreferences.mockResolvedValue({ success: true, data: initial })
    api.updatePreferences.mockResolvedValue({
      success: true,
      data: withSwitch(true),
    })
    const client = new QueryClient()
    renderPage(client)

    const toggle = await languageSwitch()
    fireEvent.click(toggle)
    await waitFor(() =>
      expect(client.getQueryData(['preferences'])).toEqual(withSwitch(true))
    )
    expect(api.updatePreferences.mock.calls).toEqual([
      [{ explanationLanguageSwitch: false }],
    ])
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  it.each([
    ['en', switchLabel, "Couldn't save the explanation language switch."],
    ['zh', '显示解释语言切换按钮', '无法保存解释语言切换设置。'],
  ] as const)(
    'restores the switch and shows the %s catalog alert on failure',
    async (locale, label, message) => {
      api.getPreferences.mockResolvedValue({
        success: true,
        data: withSwitch(null),
      })
      api.updatePreferences.mockResolvedValue({
        success: false,
        error: 'HTTP 500',
      })
      renderPage(undefined, locale)

      const toggle = await screen.findByRole('switch', { name: label })
      fireEvent.click(toggle)
      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(toggle).toHaveAttribute('aria-checked', 'true')
    }
  )

  const prefsKey = ['preferences']
  const listKey = ['word-list', 'all']
  const saveEnglish = (client: QueryClient) => {
    const lookup = renderWithIntl(
      <QueryClientProvider client={client}>
        <SaveExplanationLanguage
          shown="en"
          saved="zh-Hans"
          onSaved={jest.fn()}
        />
      </QueryClientProvider>
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Always explain in English' })
    )
    return lookup.unmount
  }

  it.each([
    ['dropdown', true],
    ['dropdown', false],
    ['AI fallback', true],
    ['AI fallback', false],
    ['Lookup', true],
    ['Lookup', false],
  ])(
    'preserves both confirmed fields with %s when the switch settles first=%s',
    async (control, switchFirst) => {
      const initial = withSwitch(null)
      const switchField = withSwitch(false).explanationLanguageSwitch
      const otherFields =
        control === 'AI fallback'
          ? {
              aiWordFallback: {
                value: false,
                effective: false,
                editable: true,
              },
            }
          : { explanationLanguage: withLanguage('en').explanationLanguage }
      const final = {
        ...initial,
        ...otherFields,
        explanationLanguageSwitch: switchField,
      }
      type Reply = Awaited<ReturnType<typeof api.updatePreferences>>
      const switchReply = Promise.withResolvers<Reply>()
      const otherReply = Promise.withResolvers<Reply>()
      api.getPreferences.mockResolvedValue({ success: true, data: initial })
      api.updatePreferences.mockImplementation((changes) =>
        'explanationLanguageSwitch' in changes
          ? switchReply.promise
          : otherReply.promise
      )
      const client = new QueryClient()
      client.setQueryData(listKey, [])
      if (control === 'Lookup') {
        const leaveLookup = saveEnglish(client)
        await waitFor(() =>
          expect(api.updatePreferences).toHaveBeenCalledTimes(1)
        )
        leaveLookup()
      }
      renderPage(client)
      const toggle = await languageSwitch()
      fireEvent.click(toggle)
      if (control === 'dropdown')
        fireEvent.change(await dropdown(), { target: { value: 'en' } })
      if (control === 'AI fallback') fireEvent.click(await aiSwitch())
      await waitFor(() =>
        expect(api.updatePreferences).toHaveBeenCalledTimes(2)
      )

      const completeSwitch = () =>
        act(async () => {
          switchReply.resolve({ success: true, data: withSwitch(false) })
        })
      const completeOther = () =>
        act(async () => {
          otherReply.resolve({
            success: true,
            data: { ...initial, ...otherFields },
          })
        })
      if (switchFirst) {
        await completeSwitch()
        await waitFor(() => expect(toggle).toBeEnabled())
        await completeOther()
      } else {
        await completeOther()
        await waitFor(() =>
          expect(client.getQueryData(prefsKey)).toMatchObject(otherFields)
        )
        await completeSwitch()
      }

      await waitFor(() => expect(client.getQueryData(prefsKey)).toEqual(final))
      expect(toggle).toHaveAttribute('aria-checked', 'false')
      if (control === 'AI fallback') {
        expect(await aiSwitch()).toHaveAttribute('aria-checked', 'false')
      } else {
        expect(await dropdown()).toHaveValue('en')
        expect(client.getQueryState(listKey)?.isInvalidated).toBe(true)
      }
    }
  )

  it('keeps the confirmed switch when a failed dropdown save refetches an older value', async () => {
    const initial = withSwitch(null)
    type Reply = Awaited<ReturnType<typeof api.getPreferences>>
    const stale = Promise.withResolvers<Reply>()
    const switchReply = Promise.withResolvers<Reply>()
    api.getPreferences
      .mockResolvedValueOnce({ success: true, data: initial })
      .mockReturnValue(stale.promise)
    api.updatePreferences.mockImplementation((changes) =>
      'explanationLanguageSwitch' in changes
        ? switchReply.promise
        : Promise.resolve({ success: false, error: 'HTTP 500' })
    )
    const client = new QueryClient()
    renderPage(client)
    const toggle = await languageSwitch()

    fireEvent.click(toggle)
    fireEvent.change(await dropdown(), { target: { value: 'en' } })
    await waitFor(() => expect(api.getPreferences).toHaveBeenCalledTimes(2))
    await act(async () =>
      switchReply.resolve({ success: true, data: withSwitch(false) })
    )
    await waitFor(() => expect(toggle).toBeEnabled())
    await act(async () => stale.resolve({ success: true, data: initial }))

    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(client.getQueryData(prefsKey)).toEqual(withSwitch(false))
  })

  it('persists the later Settings language after the pending Lookup save, even after unmount', async () => {
    let stored = withLanguage('zh-Hans')
    const releaseLookup = Promise.withResolvers<void>()
    const releaseSettings = Promise.withResolvers<void>()
    api.getPreferences.mockImplementation(async () => ({
      success: true,
      data: stored,
    }))
    api.updatePreferences.mockImplementation(
      async ({ explanationLanguage }) => {
        if (explanationLanguage === 'zh-Hans') await releaseSettings.promise
        const confirmed = withLanguage(explanationLanguage ?? '')
        stored = confirmed
        // A GET can see the committed write while its PUT response is delayed.
        if (explanationLanguage === 'en') await releaseLookup.promise
        return { success: true, data: confirmed }
      }
    )
    const client = new QueryClient()
    const leaveLookup = saveEnglish(client)
    await waitFor(() => expect(api.updatePreferences).toHaveBeenCalledTimes(1))
    leaveLookup()
    renderPage(client)
    const select = await dropdown()
    fireEvent.change(select, { target: { value: 'zh-Hans' } })
    await waitFor(() => expect(select).toBeDisabled())
    expect(api.updatePreferences.mock.calls).toEqual([
      [{ explanationLanguage: 'en' }],
    ])

    await act(async () => releaseLookup.resolve())
    await waitFor(() =>
      expect(api.updatePreferences).toHaveBeenLastCalledWith({
        explanationLanguage: 'zh-Hans',
      })
    )
    expect(stored.explanationLanguage?.effective).toBe('en')
    await act(async () => releaseSettings.resolve())

    await waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('zh-Hans')
    expect(stored.explanationLanguage?.effective).toBe('zh-Hans')
    expect(client.getQueryData(prefsKey)).toEqual(stored)
  })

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

    expect(screen.queryByRole('switch', { name: switchLabel })).toBeNull()
    expect(api.updatePreferences).toHaveBeenCalledTimes(1)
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
