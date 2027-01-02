import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AppHome from '../page'
import { apiService } from '@/services/api'
import { useExtensionStatus } from '@/hooks/useExtensionStatus'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { LOOKUP_HANDOFF_KEY } from '@/lib/lookupHandoff'
import { withBlockedSessionStorage } from '@/test-utils/blockedStorage'

const push = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: jest.fn(), refresh: jest.fn() }),
}))

jest.mock('@/services/api', () => ({
  apiService: {
    getStatsOverview: jest.fn(),
    getBillingMe: jest.fn(),
    getPreferences: jest.fn(),
    updatePreferences: jest.fn(),
  },
}))

const replace = jest.fn()
jest.mock('@/lib/navigation', () => ({
  navigateFully: (url: string, mode?: 'push' | 'replace') =>
    mode === 'replace' ? replace(url) : undefined,
}))

const auth = {
  isLoaded: true,
  isSignedIn: true,
  subject: 'account-a',
  user: { username: 'yue wang' },
}
jest.mock('@/auth/context', () => ({
  useAuthContext: () => auth,
}))

jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: jest.fn(),
}))

const mockOverview = apiService.getStatsOverview as jest.Mock
const mockBilling = apiService.getBillingMe as jest.Mock
const mockExtensionStatus = useExtensionStatus as jest.Mock

const EMPTY_TOTALS = {
  wordsRead: 0,
  articlesRead: 0,
  wordLookups: 0,
  newWords: 0,
  wordsMastered: 0,
  phraseLookups: 0,
  sentenceTranslations: 0,
  contextLookups: 0,
}

function overview(
  partial: {
    today?: Partial<typeof EMPTY_TOTALS>
    week?: Partial<typeof EMPTY_TOTALS>
    sparkline?: number[]
    vocab?: { total: number; mastered: number }
  } = {}
) {
  return {
    success: true,
    data: {
      today: { ...EMPTY_TOTALS, ...partial.today },
      week: { ...EMPTY_TOTALS, ...partial.week },
      sparkline: partial.sparkline ?? [0, 0, 0, 0, 0, 0, 0],
      vocab: partial.vocab ?? { total: 0, mastered: 0 },
      recent: [],
    },
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const tree = () => (
    <QueryClientProvider client={client}>
      <AppHome />
    </QueryClientProvider>
  )
  const view = renderWithIntl(tree())
  return { ...view, refresh: () => view.rerender(tree()) }
}

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  Object.assign(auth, {
    isLoaded: true,
    isSignedIn: true,
    subject: 'account-a',
  })
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
    success: true,
    data: { onboardingCompleted: { effective: true } },
  })
  setRuntimeEnv({})
  mockExtensionStatus.mockReturnValue('installed')
  mockBilling.mockResolvedValue({
    success: true,
    data: {
      subscription: { status: 'active', plan: 'pro', currentPeriodEnd: 0 },
      credits: {
        subscriptionBalance: 1000,
        topupBalance: 240,
        trialBalance: 0,
        trialExpiresAt: null,
      },
    },
  })
})

const STORE_URL = 'https://chromewebstore.google.com/detail/catglish'
const CARD_HEADING = 'Try Catglish in 1 minute'
const FEATURE_LINKS = ['Word Lookup', 'Rephrase', 'Reader']

const expectNoFeatureLinks = () => {
  for (const name of FEATURE_LINKS) {
    expect(screen.queryByRole('link', { name })).not.toBeInTheDocument()
  }
}

// Lets a resolved overview render before asserting on what is absent.
const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 20)))

// ADR-047 Decision 6, as revised by #624: plain-text steps and one button
// to /welcome, where the steps are done.
it('shows a user with no data a two-step card leading to /welcome', async () => {
  mockOverview.mockResolvedValue(overview())

  renderPage()

  expect(await screen.findByText('0 of 2')).toBeInTheDocument()
  expect(replace).not.toHaveBeenCalled()
  const items = within(screen.getByRole('list')).getAllByRole('listitem')
  expect(items.map((li) => li.textContent)).toEqual([
    '1Turn on Catglish for the article',
    "2Click any word you don't know",
  ])
  expect(
    within(screen.getByRole('list')).queryByRole('link')
  ).not.toBeInTheDocument()
  const toWelcome = screen
    .getAllByRole('link')
    .filter((a) => a.getAttribute('href') === '/welcome')
  expect(toWelcome).toHaveLength(1)
  expect(toWelcome[0]).toHaveAccessibleName(/^Start with a sample article/)
  expect(screen.queryByText('Today')).not.toBeInTheDocument()
})

it('says what the onboarding card gets the user', async () => {
  mockOverview.mockResolvedValue(overview())

  renderPage()

  expect(await screen.findByText(CARD_HEADING)).toBeInTheDocument()
  expect(
    screen.getByText('Read a short sample article and look up your first word.')
  ).toBeInTheDocument()
})

it('numbers the steps in an ordered list', async () => {
  mockOverview.mockResolvedValue(overview())
  mockExtensionStatus.mockReturnValue('not-installed')

  renderPage()

  const list = await screen.findByRole('list')
  expect(list.tagName).toBe('OL')
  within(list)
    .getAllByRole('listitem')
    .forEach((item, i) => expect(item).toHaveTextContent(String(i + 1)))
})

it('puts installing first on the card, with no install banner, when the extension is missing', async () => {
  setRuntimeEnv({ ENX_EXTENSION_WEB_STORE_URL: STORE_URL })
  mockOverview.mockResolvedValue(overview())
  mockExtensionStatus.mockReturnValue('not-installed')

  renderPage()

  expect(await screen.findByText('0 of 3')).toBeInTheDocument()
  const items = within(screen.getByRole('list')).getAllByRole('listitem')
  expect(items[0]).toHaveTextContent('Add Catglish to Chrome')
  expect(
    screen
      .getAllByRole('link')
      .filter((a) => a.getAttribute('href') === '/welcome')
  ).toHaveLength(1)
  expect(
    screen.queryByRole('link', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByText(/Add Catglish to Chrome to look up words/)
  ).not.toBeInTheDocument()
})

it('holds the card and the banner until the extension check has answered', async () => {
  mockOverview.mockResolvedValue(overview())
  mockExtensionStatus.mockReturnValue('unknown')

  renderPage()

  await waitFor(() => expect(mockOverview).toHaveBeenCalled())
  await settle()
  expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
  expect(screen.queryByText(/extension connected/)).not.toBeInTheDocument()
  expect(screen.queryByText('Today')).not.toBeInTheDocument()
})

it('does not say the extension is connected while the onboarding card shows', async () => {
  mockOverview.mockResolvedValue(overview())

  renderPage()

  expect(await screen.findByText(CARD_HEADING)).toBeInTheDocument()
  expect(
    screen.queryByText('Catglish extension connected')
  ).not.toBeInTheDocument()
})

it('keeps the install banner hidden while the overview loads', async () => {
  setRuntimeEnv({ ENX_EXTENSION_WEB_STORE_URL: STORE_URL })
  mockOverview.mockReturnValue(new Promise(() => {}))
  mockExtensionStatus.mockReturnValue('not-installed')

  renderPage()

  await waitFor(() => expect(mockOverview).toHaveBeenCalled())
  await settle()
  expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
})

it('shows no feature links to a user with no data', async () => {
  mockOverview.mockResolvedValue(overview())

  renderPage()

  expect(await screen.findByText(CARD_HEADING)).toBeInTheDocument()
  expectNoFeatureLinks()
})

it('shows no feature links to a returning user (the sidebar has them)', async () => {
  mockOverview.mockResolvedValue(overview({ vocab: { total: 5, mastered: 0 } }))

  renderPage()

  expect(await screen.findByText('Today')).toBeInTheDocument()
  expectNoFeatureLinks()
})

it('leads a returning user with their own numbers, not a document list', async () => {
  mockOverview.mockResolvedValue(
    overview({
      today: { wordsRead: 1237, wordLookups: 14 },
      week: { wordsRead: 8400 },
      sparkline: [400, 0, 1200, 900, 0, 300, 1237],
      vocab: { total: 312, mastered: 48 },
    })
  )

  renderPage()

  expect(await screen.findByText('Today')).toBeInTheDocument()
  // Rounded, because reading volume is inferred (ADR-028 Decision 8).
  expect(screen.getByText('1,200')).toBeInTheDocument()
  expect(screen.getByText('14')).toBeInTheDocument()
  expect(screen.getByText('312')).toBeInTheDocument()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
  expect(screen.queryByText('Continue reading')).not.toBeInTheDocument()
})

it('links the status strip to the full stats page', async () => {
  mockOverview.mockResolvedValue(overview({ vocab: { total: 5, mastered: 0 } }))

  renderPage()

  const strip = await screen.findByRole('link', { name: /Today/ })
  expect(strip).toHaveAttribute('href', '/stats')
})

it('hides the plan card when billing fails instead of taking the page down', async () => {
  mockOverview.mockResolvedValue(overview({ vocab: { total: 5, mastered: 0 } }))
  mockBilling.mockResolvedValue({ success: false, error: 'boom' })

  renderPage()

  expect(await screen.findByText('Today')).toBeInTheDocument()
  await waitFor(() =>
    expect(screen.queryByText(/credits/)).not.toBeInTheDocument()
  )
})

it('keeps a stats failure from blanking the rest of Home', async () => {
  setRuntimeEnv({ ENX_EXTENSION_WEB_STORE_URL: STORE_URL })
  mockOverview.mockResolvedValue({ success: false, error: 'boom' })
  mockExtensionStatus.mockReturnValue('not-installed')

  renderPage()

  // No strip, no onboarding (which would be wrong -- we don't know whether
  // this user is new), but the rest of the page still works.
  expect(
    await screen.findByRole('link', { name: 'Add to Chrome' })
  ).toHaveAttribute('href', STORE_URL)
  expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
  expect(screen.queryByText('Today')).not.toBeInTheDocument()
})

it('offers a returning user without the extension the install banner', async () => {
  setRuntimeEnv({ ENX_EXTENSION_WEB_STORE_URL: STORE_URL })
  mockOverview.mockResolvedValue(overview({ vocab: { total: 5, mastered: 0 } }))
  mockExtensionStatus.mockReturnValue('not-installed')

  renderPage()

  expect(
    await screen.findByRole('link', { name: 'Add to Chrome' })
  ).toHaveAttribute('href', STORE_URL)
})

// #641: /app is the normal post-authentication destination.
it('takes a new user directly to Welcome before showing the Home checklist', async () => {
  mockOverview.mockResolvedValue(overview())
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
    success: true,
    data: { onboardingCompleted: { effective: false } },
  })
  renderPage()
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/welcome'))
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
})

it('opens the workbench for a new China user before extension activation', async () => {
  setRuntimeEnv({ EDITION: 'cn' })
  mockOverview.mockResolvedValue(overview())
  mockExtensionStatus.mockReturnValue('not-installed')
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
    success: true,
    data: { onboardingCompleted: { effective: false } },
  })
  renderPage()
  expect(await screen.findByText('1,240')).toBeInTheDocument()
  expect(replace).not.toHaveBeenCalled()
  expect(screen.queryByRole('link', { name: /credits/i })).toBeNull()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
})

it('waits for account history before choosing the post-authentication destination', async () => {
  mockOverview.mockResolvedValue(overview())
  ;(apiService.getPreferences as jest.Mock).mockReturnValue(
    new Promise(() => {})
  )
  renderPage()
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Opening your setup guide'
  )
  expect(replace).not.toHaveBeenCalled()
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
})

it('keeps a user who skipped setup on Home without a redirect loop', async () => {
  mockOverview.mockResolvedValue(overview())
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
    success: true,
    data: {
      onboardingCompleted: { effective: false },
      onboardingOutcome: { effective: 'skipped' },
    },
  })
  renderPage()
  await screen.findByText(CARD_HEADING)
  expect(replace).not.toHaveBeenCalled()
})

describe('plan card beta pool', () => {
  function billingWithBeta(betaBalance: number, betaExpiresAt: number) {
    mockBilling.mockResolvedValue({
      success: true,
      data: {
        subscription: { status: 'active', plan: 'pro', currentPeriodEnd: 0 },
        credits: {
          subscriptionBalance: 1000,
          topupBalance: 240,
          trialBalance: 0,
          trialExpiresAt: null,
          betaBalance,
          betaExpiresAt,
        },
      },
    })
  }
  const week = 7 * 24 * 60 * 60

  it('adds the live beta pool to the total and names it with its expiry', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 5, mastered: 0 } })
    )
    billingWithBeta(500, Math.floor(Date.now() / 1000) + week)
    renderPage()
    expect(
      await screen.findByText(/^500 beta credits · expires /)
    ).toBeInTheDocument()
    expect(screen.getByText('1,740')).toBeInTheDocument()
  })

  it('shows no beta line for an empty or expired pool', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 5, mastered: 0 } })
    )
    billingWithBeta(500, Math.floor(Date.now() / 1000) - week)
    renderPage()
    await screen.findByText(/from plan/)
    expect(screen.queryByText(/beta credits/)).not.toBeInTheDocument()
  })

  it('shows no beta line for an empty pool that has not expired', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 5, mastered: 0 } })
    )
    billingWithBeta(0, Math.floor(Date.now() / 1000) + week)
    renderPage()
    await screen.findByText(/from plan/)
    expect(screen.queryByText(/beta credits/)).not.toBeInTheDocument()
  })
})

it('keeps legacy users with lookups on Home even without a completion flag', async () => {
  mockOverview.mockResolvedValue(overview({ vocab: { total: 5, mastered: 0 } }))
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
    success: true,
    data: { onboardingCompleted: { effective: false } },
  })
  renderPage()
  await screen.findByText('Today')
  expect(replace).not.toHaveBeenCalled()
})

const closeName = 'Dismiss onboarding checklist'
const prefs = (dismissed: boolean, editable = true) => ({
  success: true,
  data: {
    onboardingCompleted: { effective: true },
    homeOnboardingChecklistDismissed: {
      effective: dismissed,
      editable,
      value: dismissed,
    },
  },
})

it('dismisses only after a confirmed save and shows actual zero statistics without an install banner', async () => {
  mockOverview.mockResolvedValue(overview())
  mockExtensionStatus.mockReturnValue('not-installed')
  setRuntimeEnv({ ENX_EXTENSION_WEB_STORE_URL: STORE_URL })
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue(prefs(false))
  let confirm!: (reply: ReturnType<typeof prefs>) => void
  const update = apiService.updatePreferences as jest.Mock
  update.mockReturnValue(
    new Promise((resolve) => {
      confirm = resolve
    })
  )
  renderPage()
  const close = await screen.findByRole('button', { name: closeName })
  fireEvent.click(close)
  await waitFor(() => expect(close).toBeDisabled())
  fireEvent.click(close)
  expect(screen.getByText(CARD_HEADING)).toBeVisible()
  expect(update.mock.calls).toEqual([
    [{ homeOnboardingChecklistDismissed: true }],
  ])
  await act(async () => confirm(prefs(true)))
  const strip = await screen.findByRole('link', { name: /Today/ })
  expect(within(strip).getAllByText('0')).toHaveLength(4)
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(replace).not.toHaveBeenCalled()
})

it.each(['failed', 'unconfirmed', 'missing confirmation'])(
  'keeps the checklist retryable after a %s save',
  async (failure) => {
    mockOverview.mockResolvedValue(overview())
    ;(apiService.getPreferences as jest.Mock).mockResolvedValue(prefs(false))
    const update = apiService.updatePreferences as jest.Mock
    update
      .mockResolvedValueOnce(
        failure === 'failed'
          ? { success: false }
          : failure === 'unconfirmed'
            ? prefs(false)
            : { success: true, data: {} }
      )
      .mockResolvedValueOnce(prefs(true))
    renderPage()
    const close = await screen.findByRole('button', { name: closeName })
    fireEvent.click(close)
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again/i)
    expect(close).toBeEnabled()
    expect(screen.getByText(CARD_HEADING)).toBeVisible()
    fireEvent.click(close)
    expect(await screen.findByText('Today')).toBeVisible()
  }
)

it.each([undefined, false])(
  'does not offer unsupported dismissal (editable: %s)',
  async (editable) => {
    mockOverview.mockResolvedValue(overview())
    if (editable === false)
      (apiService.getPreferences as jest.Mock).mockResolvedValue(
        prefs(false, false)
      )
    renderPage()
    await screen.findByText(CARD_HEADING)
    expect(
      screen.queryByRole('button', { name: closeName })
    ).not.toBeInTheDocument()
    expect(apiService.updatePreferences).not.toHaveBeenCalled()
  }
)

it('restores a persisted dismissal on reload and after signing in again', async () => {
  mockOverview.mockResolvedValue(overview())
  ;(apiService.getPreferences as jest.Mock).mockResolvedValue(prefs(true))
  const first = renderPage()
  expect(await screen.findByText('Today')).toBeVisible()
  first.unmount()
  const second = renderPage()
  await screen.findByText('Today')
  auth.isSignedIn = false
  second.refresh()
  expect(screen.queryByText('Today')).not.toBeInTheDocument()
  auth.isSignedIn = true
  second.refresh()
  await screen.findByText('Today')
  expect(screen.queryByText(CARD_HEADING)).not.toBeInTheDocument()
})

it('waits for authentication and ignores a previous account read', async () => {
  auth.isLoaded = false
  mockOverview.mockResolvedValue(overview())
  const read = apiService.getPreferences as jest.Mock
  let finish!: (reply: ReturnType<typeof prefs>) => void
  read
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    .mockResolvedValue(prefs(false))
  const view = renderPage()
  await settle()
  expect(read).not.toHaveBeenCalled()
  auth.isLoaded = true
  view.refresh()
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  auth.subject = 'account-b'
  view.refresh()
  expect(await screen.findByRole('button', { name: closeName })).toBeEnabled()
  await act(async () => finish(prefs(true)))
  expect(screen.getByText(CARD_HEADING)).toBeVisible()
})

it('isolates a populated cache and late dismissal write on account switch', async () => {
  mockOverview.mockResolvedValue(overview())
  const read = apiService.getPreferences as jest.Mock
  read.mockResolvedValue(prefs(false))
  let finish!: (reply: ReturnType<typeof prefs>) => void
  ;(apiService.updatePreferences as jest.Mock).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const view = renderPage()
  fireEvent.click(await screen.findByRole('button', { name: closeName }))
  await waitFor(() =>
    expect(apiService.updatePreferences).toHaveBeenCalledTimes(1)
  )
  auth.subject = 'account-b'
  view.refresh()
  expect(await screen.findByRole('button', { name: closeName })).toBeEnabled()
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => finish(prefs(true)))
  expect(screen.getByText(CARD_HEADING)).toBeVisible()
  expect(screen.getByRole('button', { name: closeName })).toBeEnabled()
})

describe('header word lookup', () => {
  it('shows the lookup input on a returning user header and hands off on submit without a solid brand button', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 12, mastered: 2 } })
    )
    renderPage()

    const input = await screen.findByLabelText('Look up a word')
    const form = input.closest('form')!
    expect(within(form).queryByRole('button')).not.toBeInTheDocument()
    expect(within(form).queryByRole('link')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '  serendipity  ' } })
    fireEvent.submit(form)

    const stashed = JSON.parse(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)!)
    expect(stashed).toEqual({ word: 'serendipity', token: expect.any(String) })
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith(
      `/lookup?word=serendipity&handoff=${encodeURIComponent(stashed.token)}`
    )
  })

  it('still navigates to /lookup when reading sessionStorage throws', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 12, mastered: 2 } })
    )
    renderPage()

    const input = await screen.findByLabelText('Look up a word')
    const form = input.closest('form')!
    await withBlockedSessionStorage(() => {
      fireEvent.change(input, { target: { value: 'serendipity' } })
      fireEvent.submit(form)

      expect(push).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledWith('/lookup?word=serendipity')
    })
  })

  it('ignores blank and whitespace-only submissions and stays on Home', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 5, mastered: 0 } })
    )
    renderPage()

    const input = await screen.findByLabelText('Look up a word')
    const form = input.closest('form')!

    fireEvent.submit(form)
    fireEvent.change(input, { target: { value: '   \t  ' } })
    fireEvent.submit(form)

    expect(sessionStorage.getItem(LOOKUP_HANDOFF_KEY)).toBeNull()
    expect(push).not.toHaveBeenCalled()
  })

  it('keeps the new-user header without a lookup input', async () => {
    mockOverview.mockResolvedValue(
      overview({ vocab: { total: 0, mastered: 0 } })
    )
    renderPage()

    await screen.findByText(CARD_HEADING)
    expect(screen.queryByLabelText('Look up a word')).not.toBeInTheDocument()
  })
})
