import {
  act,
  fireEvent,
  render as bareRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { RenderOptions } from '@testing-library/react'
import { IntlWrapper } from '@/test-utils/intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import WelcomeGuide from '../WelcomeGuide'
import AppHome from '@/app/(default)/(app)/app/page'
import { apiService } from '@/services/api'
import { useAuthContext } from '@/auth/context'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import type { TrialTerms } from '@/lib/trialTerms'

jest.mock('@/services/api', () => ({
  apiService: {
    getPreferences: jest.fn(),
    updatePreferences: jest.fn(),
    getStatsOverview: jest.fn(),
  },
}))

const replace = jest.fn()
const push = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push, refresh: jest.fn() }),
  usePathname: () => '/welcome',
}))
// Full-page loads are recorded on the same spies the router used to take.
jest.mock('@/lib/navigation', () => ({
  navigateFully: (url: string, mode?: 'push' | 'replace') =>
    (mode === 'replace' ? replace : push)(url),
}))

// Every render here is in English unless a test passes another language.
function render(ui: React.ReactElement, options?: RenderOptions) {
  return bareRender(ui, { wrapper: IntlWrapper('en'), ...options })
}

jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'installed',
}))
jest.mock(
  '@/components/app/home/OnboardingChecklist',
  () =>
    function MockOnboardingChecklist() {
      return <div>Dashboard setup</div>
    }
)

jest.mock('@/auth/context', () => ({ useAuthContext: jest.fn() }))

const mockAuth = useAuthContext as jest.Mock
const mockPreferences = apiService.getPreferences as jest.Mock
const mockUpdatePreferences = apiService.updatePreferences as jest.Mock
const mockOverview = apiService.getStatsOverview as jest.Mock

const pref = (effective: boolean) => ({
  value: null,
  effective,
  editable: true,
})

function preferences(onboardingCompleted: boolean, outcome?: string) {
  return {
    success: true,
    data: {
      aiWordFallback: pref(false),
      aiWordFallbackNoticeAck: pref(false),
      onboardingCompleted: pref(onboardingCompleted),
      ...(outcome === undefined
        ? {}
        : {
            onboardingOutcome: {
              value: outcome,
              effective: outcome,
              editable: true,
            },
          }),
    },
  }
}

function overview(vocabTotal: number) {
  return {
    success: true,
    data: {
      vocab: { total: vocabTotal, mastered: 0 },
    },
  }
}

let sendMessage: jest.Mock

function installExtension({ isOnToolbar = false } = {}) {
  sendMessage = jest.fn((_id, message, cb) => {
    if (message.type === 'enx:status') {
      cb({ ok: true, version: '1.0.0', isOnToolbar })
    } else {
      cb({ ok: true })
    }
  })
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage },
  }
}

function pendingAccountRead(pending: string) {
  const request = pending === 'preferences' ? mockPreferences : mockOverview
  let resolveRead!: (value: unknown) => void
  request.mockReturnValue(
    new Promise((resolve) => {
      resolveRead = resolve
    })
  )
  return () => {
    if (pending === 'preferences') {
      expect(mockUpdatePreferences).not.toHaveBeenCalled()
      resolveRead(preferences(false, 'unset'))
    }
  }
}

function signedIn() {
  mockAuth.mockReturnValue({
    isLoaded: true,
    isSignedIn: true,
    subject: 'account-a',
  })
}

const ACCOUNT_COPY =
  /Words you look up while signed in appear underlined when you see them again, your Word List syncs across devices, and you get sentence translation and AI explanations\./

function setMarks({ learning = false, lookedUp = false } = {}) {
  const html = document.documentElement
  for (const [name, on, value] of [
    ['data-enx-learning', learning, 'on'],
    ['data-enx-looked-up', lookedUp, '1'],
  ] as const) {
    if (on) html.setAttribute(name, value)
    else html.removeAttribute(name)
  }
}

// Polls run every 20 ms here instead of every 2 s.
const POLL_MS = 20

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retryDelay: 0 } },
  })
}

function renderGuide(
  fromInstall = false,
  client = newClient(),
  trialTerms: TrialTerms = { status: 'unknown' }
) {
  return render(
    <QueryClientProvider client={client}>
      <WelcomeGuide
        fromInstall={fromInstall}
        pollMs={POLL_MS}
        trialTerms={trialTerms}
      />
    </QueryClientProvider>
  )
}

const step = (title: string | RegExp) =>
  screen
    .getByText(title, { selector: 'li > div > p' })
    .closest('li') as HTMLElement

function expectWelcomeChoicesWithoutNavigation() {
  expect(
    screen.getByRole('link', { name: 'Go to your dashboard' })
  ).toHaveAttribute('href', '/app')
  expect(replace).not.toHaveBeenCalled()
  expect(push).not.toHaveBeenCalled()
  expect(mockUpdatePreferences).not.toHaveBeenCalled()
}

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: '',
  })
  ;(global as unknown as { chrome?: unknown }).chrome = undefined
  document.documentElement.removeAttribute('data-enx-learning')
  document.documentElement.removeAttribute('data-enx-looked-up')
  document.documentElement.removeAttribute('data-enx-extension')
  sessionStorage.clear()
  mockAuth.mockReturnValue({ isLoaded: true, isSignedIn: false, subject: null })
  mockPreferences.mockResolvedValue(preferences(false))
  mockUpdatePreferences.mockResolvedValue(preferences(true))
  mockOverview.mockResolvedValue(overview(0))
})

it.each([false, true])(
  'refreshes returning visitor capability after sampling (failed poll: %s)',
  async (failedPoll) => {
    installExtension({ isOnToolbar: true })
    setMarks({ learning: true, lookedUp: true })
    renderGuide()
    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: 'Create free account' })
      ).toHaveClass('bg-brand')
    )
    if (failedPoll)
      sendMessage.mockImplementationOnce((_id, _message, cb) =>
        cb({ ok: false })
      )
    sendMessage.mockImplementation((_id, _message, cb) =>
      cb({ ok: true, isOnToolbar: true, requiresSignInForLearningMode: true })
    )
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Sign in' })).toHaveClass(
        'bg-brand'
      )
    )
    expect(step('Sign in')).toHaveAttribute('aria-current', 'step')
    expect(screen.getAllByRole('listitem')[2]).toBe(step('Sign in'))
    expect(
      screen.getByRole('link', { name: 'Create free account' })
    ).not.toHaveClass('bg-brand')
  }
)

it('keeps both returning account actions secondary until pin is skipped', async () => {
  installExtension()
  sendMessage.mockImplementation((_id, _message, cb) =>
    cb({ ok: true, isOnToolbar: false, requiresSignInForLearningMode: true })
  )
  await act(async () => {
    renderGuide()
  })
  await waitFor(() =>
    expect(step('Pin the Catglish icon')).toHaveAttribute(
      'aria-current',
      'step'
    )
  )
  const pin = step('Pin the Catglish icon')
  expect(pin).toHaveAttribute('aria-current', 'step')
  expect(
    screen.getByText(/Sign in to turn on Catglish, sync your Word List/)
  ).toBeVisible()
  const signIn = screen.getByRole('link', { name: 'Sign in' })
  const create = screen.getByRole('link', { name: 'Create free account' })
  for (const link of [signIn, create]) {
    expect(link).toBeVisible()
    expect(link).toHaveClass('border', 'bg-background')
    expect(link).not.toHaveClass('bg-brand')
  }
  await act(async () => {
    fireEvent.click(within(pin).getByRole('button', { name: 'Skip' }))
  })
  expect(step('Sign in')).toHaveAttribute('aria-current', 'step')
  expect(signIn).toHaveClass('bg-brand')
  expect(create).not.toHaveClass('bg-brand')
})

it('shows signed-out pinned visitors the account row last, expanded, while Turn on Catglish is current', async () => {
  installExtension({ isOnToolbar: true })
  renderGuide()

  await screen.findByText('Catglish extension installed')
  expect(
    within(step('Catglish extension installed')).getByLabelText('Done')
  ).toBeInTheDocument()
  const items = screen.getAllByRole('listitem')
  expect(items).toHaveLength(5)
  expect(items[4]).toBe(step('Create your free account'))
  const enable = step('Turn on Catglish')
  expect(enable).toHaveAttribute('aria-current', 'step')
  expect(within(enable).getByLabelText('Current step')).toBeInTheDocument()

  const signIn = step('Create your free account')
  expect(signIn).not.toHaveAttribute('aria-current')
  expect(within(signIn).getByLabelText('To do')).toBeInTheDocument()
  expect(within(signIn).getByText(ACCOUNT_COPY)).toHaveClass(
    'text-muted-foreground'
  )
  // Unknown trial terms: keep the generic sentence (#1238).
  expect(
    within(signIn).getByText('Free AI credits included to get you started.')
  ).toBeInTheDocument()
  expect(within(signIn).getAllByRole('link')).toHaveLength(2)
  const create = within(signIn).getByRole('link', {
    name: 'Create free account',
  })
  expect(create).toHaveAttribute('href', '/sign-up?redirect_url=%2Fwelcome')
  // Secondary style until the account step is current.
  expect(create.className).toMatch(/border/)
  expect(create.className).not.toMatch(/bg-brand/)
  const signInLink = within(signIn).getByRole('link', { name: 'Sign in' })
  expect(signInLink).toHaveAttribute('href', '/sign-in?redirect_url=%2Fwelcome')
  expect(signInLink.closest('p')).toHaveTextContent(
    /^Already have an account\? Sign in$/
  )
  // Signed-out visits make no stats request.
  expect(mockOverview).not.toHaveBeenCalled()
  expect(mockPreferences).not.toHaveBeenCalled()
})

it('names the trial amount and length on the sign-in step when terms are known', async () => {
  installExtension({ isOnToolbar: true })
  setMarks({ learning: true, lookedUp: true })
  renderGuide(false, newClient(), {
    status: 'terms',
    amount: 100,
    ttlDays: 30,
  })

  await screen.findByText('Catglish extension installed')
  const signIn = step('Create your free account')
  expect(
    within(signIn).getByText('100 free AI credits included, valid for 30 days.')
  ).toBeInTheDocument()
  expect(
    within(signIn).queryByText('Free AI credits included to get you started.')
  ).toBeNull()
})

it('hides the credits line on the sign-in step when the trial is off', async () => {
  installExtension({ isOnToolbar: true })
  renderGuide(false, newClient(), { status: 'off' })

  await screen.findByText('Catglish extension installed')
  const signIn = step('Create your free account')
  expect(within(signIn).queryByText(/free AI credits included/i)).toBeNull()
  expect(within(signIn).getByText(ACCOUNT_COPY)).toBeInTheDocument()
})

it('shows signed-out visitors the sample article with the extension and the walkthrough without it', async () => {
  installExtension()
  const { unmount } = renderGuide()
  await screen.findByText('Catglish extension installed')
  expect(
    screen.getByRole('heading', { name: 'Welcome to Catglish' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('region', { name: 'Sample article' })
  ).toBeInTheDocument()
  // Never auto-enables learning mode.
  expect(document.documentElement).not.toHaveAttribute('data-enx-learning')
  expect(sendMessage).not.toHaveBeenCalledWith(
    'test-ext-id',
    expect.objectContaining({ type: 'enx:enable-reader' }),
    expect.any(Function)
  )
  unmount()
  ;(global as unknown as { chrome?: unknown }).chrome = undefined
  renderGuide()
  await screen.findByText('Add Catglish to Chrome')
  expect(
    screen.queryByRole('region', { name: 'Sample article' })
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('region', { name: 'How to install' })
  ).toBeInTheDocument()
})

it('hides the article until authentication is resolved', async () => {
  mockAuth.mockReturnValue({
    isLoaded: false,
    isSignedIn: false,
    subject: null,
  })
  await act(async () => {
    renderGuide()
  })
  expect(
    screen.queryByRole('region', { name: 'Sample article' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('heading', { name: 'The Quiet Power of a Short Walk' })
  ).not.toBeInTheDocument()
})

describe('word-lookup illustration', () => {
  const ALT =
    'An English article: click a word and Catglish shows its meaning in a small card'
  const CAPTION = 'Click any word while you read — see its meaning in context.'

  const expectIllustration = () => {
    const image = screen.getByRole('img', { name: ALT })
    expect(image).toHaveAttribute('src', '/onboarding/word-lookup.svg')
    expect(image.closest('a')).toBeNull()
    expect(screen.getByText(CAPTION)).toHaveClass('text-muted-foreground')
    expect(
      screen.queryByRole('region', { name: 'Sample article' })
    ).not.toBeInTheDocument()
  }

  it('shows a confirmed signed-out visitor with the extension the sample article, not the illustration', async () => {
    installExtension()
    renderGuide()
    await screen.findByRole('region', { name: 'Sample article' })
    expect(screen.queryByRole('img', { name: ALT })).not.toBeInTheDocument()
  })

  it('shows the illustration while authentication is unresolved and the extension is in', async () => {
    mockAuth.mockReturnValue({
      isLoaded: false,
      isSignedIn: false,
      subject: null,
    })
    installExtension()
    await act(async () => {
      renderGuide()
    })
    await waitFor(() => expectIllustration())
  })

  it.each(['preferences', 'stats'])(
    'shows no right column while signed in and %s is loading',
    async (pending) => {
      signedIn()
      installExtension()
      const request = pending === 'preferences' ? mockPreferences : mockOverview
      request.mockReturnValue(new Promise(() => {}))
      renderGuide()
      await screen.findByText('Loading…')
      expect(screen.queryByRole('img', { name: ALT })).not.toBeInTheDocument()
      expect(screen.queryByText(CAPTION)).not.toBeInTheDocument()
      expect(
        screen.queryByRole('region', { name: 'Sample article' })
      ).not.toBeInTheDocument()
    }
  )

  it('keeps the sample article, not the illustration, on the signed-in steps', async () => {
    signedIn()
    installExtension()
    renderGuide()
    await screen.findByRole('region', { name: 'Sample article' })
    expect(screen.queryByRole('img', { name: ALT })).not.toBeInTheDocument()
  })
})

describe('brand mark', () => {
  const brandLink = () =>
    within(screen.getByRole('banner')).getByRole('link', { name: /^Catglish/ })

  const expectBrandMarkLinksHome = () => {
    const link = brandLink()
    expect(within(link).getByTestId('logo-mark')).toBeInTheDocument()
    expect(link).toHaveAttribute('href', '/')
  }

  it('links the logo and name home for a signed-out visitor', async () => {
    renderGuide()
    await screen.findByText('Add Catglish to Chrome')
    expectBrandMarkLinksHome()
  })

  it('links the logo and name home on the signed-in steps', async () => {
    signedIn()
    installExtension()
    renderGuide()
    await screen.findByRole('region', { name: 'Sample article' })
    expectBrandMarkLinksHome()
  })

  it('links the logo and name home once finished', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    mockOverview.mockResolvedValue(overview(12))
    renderGuide()
    await screen.findByRole('heading', { name: "You're all set" })
    expectBrandMarkLinksHome()
  })

  it('leaves a returning account with an unset outcome without recording a skip', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    mockPreferences.mockResolvedValue(preferences(false, 'unset'))
    mockOverview.mockResolvedValue(overview(12))
    renderGuide()
    await screen.findByRole('heading', { name: "You're all set" })
    fireEvent.click(brandLink())
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it.each(['preferences', 'stats'])(
    'counts a click as Skip setup but lands home when signed in, even while %s is loading',
    async (pending) => {
      signedIn()
      installExtension()
      const resolvePreferences = pendingAccountRead(pending)
      renderGuide()
      await screen.findByText('Loading…')

      expect(fireEvent.click(brandLink())).toBe(false)

      resolvePreferences()
      await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
      expect(push).not.toHaveBeenCalledWith('/app')
      expect(mockUpdatePreferences).toHaveBeenCalledWith({
        onboardingCompleted: true,
        ...(pending === 'preferences' ? { onboardingOutcome: 'skipped' } : {}),
      })
    }
  )

  it('preserves a completed outcome when leaving before preferences load', async () => {
    signedIn()
    installExtension()
    let resolveRead!: (value: ReturnType<typeof preferences>) => void
    mockPreferences.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      })
    )
    renderGuide()
    await screen.findByText('Loading…')
    fireEvent.click(brandLink())
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
    resolveRead(preferences(true, 'completed'))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it('opens Home, not /welcome, on /app after leaving by the brand mark', async () => {
    signedIn()
    installExtension()
    // Like the server: once written, the flag reads back as set.
    mockUpdatePreferences.mockImplementation(async () => {
      mockPreferences.mockResolvedValue(preferences(true))
      return preferences(true)
    })
    const client = newClient()
    const first = renderGuide(false, client)
    await screen.findByRole('region', { name: 'Sample article' })

    fireEvent.click(brandLink())
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
    first.unmount()
    render(
      <QueryClientProvider client={client}>
        <AppHome />
      </QueryClientProvider>
    )

    expect(await screen.findByText('Dashboard setup')).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalledWith('/welcome')
  })

  it.each([
    ['signed out', { isLoaded: true, isSignedIn: false, subject: null }],
    [
      'authentication is unresolved',
      { isLoaded: false, isSignedIn: false, subject: null },
    ],
  ])(
    'follows the link home without writing anything when %s',
    async (_state, auth) => {
      mockAuth.mockReturnValue(auth)
      await act(async () => {
        renderGuide()
      })

      expect(fireEvent.click(brandLink())).toBe(true)

      expect(push).not.toHaveBeenCalled()
      expect(mockUpdatePreferences).not.toHaveBeenCalled()
    }
  )

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])(
    'leaves a %s click to the browser and writes nothing',
    async (modifier) => {
      signedIn()
      installExtension()
      renderGuide()
      await screen.findByRole('region', { name: 'Sample article' })

      expect(fireEvent.click(brandLink(), { [modifier]: true })).toBe(true)

      expect(push).not.toHaveBeenCalled()
      expect(mockUpdatePreferences).not.toHaveBeenCalled()
    }
  )
})

describe('install walkthrough (#1101)', () => {
  const walkthrough = () =>
    screen.queryByRole('region', { name: 'How to install' })
  const article = () => screen.queryByRole('region', { name: 'Sample article' })

  it.each([
    [
      'a signed-out visitor',
      { isLoaded: true, isSignedIn: false, subject: null },
    ],
    [
      'a visitor whose sign-in is unresolved',
      { isLoaded: false, isSignedIn: false, subject: null },
    ],
    [
      'a signed-in new user',
      { isLoaded: true, isSignedIn: true, subject: 'account-a' },
    ],
  ])('shows %s without the extension how to install', async (_, auth) => {
    mockAuth.mockReturnValue(auth)
    renderGuide()
    expect(
      await screen.findByRole('region', { name: 'How to install' })
    ).toBeInTheDocument()
    expect(article()).not.toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: /Add to Chrome/ })
    ).toBeInTheDocument()
  })

  it('shows the finished view how to reinstall a missing extension', async () => {
    signedIn()
    mockOverview.mockResolvedValue(overview(12))
    renderGuide(false)
    await screen.findByRole('heading', { name: "You're all set" })
    expect(
      await screen.findByRole('region', { name: 'How to install' })
    ).toBeInTheDocument()
    expect(article()).not.toBeInTheDocument()
  })

  it('keeps the right column empty until the extension first answers', async () => {
    signedIn()
    // An extension that never answers: detection is still running.
    ;(global as unknown as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: jest.fn() },
    }
    renderGuide()
    await screen.findByText('Checking extension…')
    expect(screen.getByTestId('welcome-panel-pending')).toBeInTheDocument()
    expect(walkthrough()).not.toBeInTheDocument()
    expect(article()).not.toBeInTheDocument()
  })

  it('keeps the same sample article mounted when the first lookup finishes the guide', async () => {
    signedIn()
    installExtension()
    mockOverview
      .mockResolvedValueOnce(overview(0))
      .mockResolvedValue(overview(1))
    renderGuide(true)
    const before = await screen.findByRole('region', {
      name: 'Sample article',
    })
    document.documentElement.setAttribute('data-enx-learning', 'on')
    await screen.findByRole('heading', { name: "You're all set" })
    // Past the live status flip the finished view triggers.
    await act(() => new Promise((r) => setTimeout(r, POLL_MS * 3)))
    expect(screen.getByRole('region', { name: 'Sample article' })).toBe(before)
  })
})

it('expands only installation for a signed-out visitor without the extension', async () => {
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/x',
  })
  renderGuide()
  await screen.findByRole('link', { name: 'Add to Chrome' })
  expect(screen.getAllByRole('listitem')).toHaveLength(5)
  expect(
    within(step('Add Catglish to Chrome')).getByLabelText('Current step')
  ).toBeInTheDocument()
  // The account row stays open beside the install step, in its secondary style.
  expect(
    within(step('Create your free account')).getByLabelText('To do')
  ).toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Create free account' }).className
  ).not.toMatch(/bg-brand/)
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument()
})

it('never flashes the install step at a visitor who has the extension', async () => {
  installExtension({ isOnToolbar: true })
  renderGuide()

  expect(screen.queryByText('Add Catglish to Chrome')).not.toBeInTheDocument()
  await screen.findByText('Catglish extension installed')
  expect(screen.queryByText('Add Catglish to Chrome')).not.toBeInTheDocument()
})

it('brings an installing visitor back to /welcome?src=install after sign-up or sign-in', async () => {
  installExtension({ isOnToolbar: true })
  renderGuide(true)

  await screen.findByText('Catglish extension installed')
  expect(
    screen.getByRole('link', { name: 'Create free account' })
  ).toHaveAttribute('href', '/sign-up?redirect_url=%2Fwelcome%3Fsrc%3Dinstall')
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/sign-in?redirect_url=%2Fwelcome%3Fsrc%3Dinstall'
  )
})

// Wait for account history before choosing the steps or confirmation.
it('shows only a loading status to a signed-in install arrival until the account history loads', async () => {
  signedIn()
  installExtension()
  mockPreferences.mockReturnValue(new Promise(() => {}))
  renderGuide(true)

  expect(
    await screen.findByRole('status', { name: 'Loading' })
  ).toBeInTheDocument()
  expect(
    screen.queryByRole('heading', { name: 'Welcome to Catglish' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Skip setup' })
  ).not.toBeInTheDocument()
})

it.each([true, false])(
  'keeps a returning account on Welcome (fromInstall=%s)',
  async (fromInstall) => {
    signedIn()
    installExtension({ isOnToolbar: true })
    mockPreferences.mockResolvedValue(preferences(true))
    mockOverview.mockResolvedValue(overview(3))
    renderGuide(fromInstall)

    await screen.findByRole('heading', { name: "You're all set" })
    await screen.findByText('Catglish icon pinned')
    expectWelcomeChoicesWithoutNavigation()
  }
)

it('offers a disabled install button while the store link is not set', async () => {
  renderGuide()

  const button = await screen.findByRole('button', {
    name: 'Coming soon to the Chrome Web Store',
  })
  expect(button).toBeDisabled()
})

it('links the install button to the store once the link is set', async () => {
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/x',
  })
  renderGuide()

  expect(
    await screen.findByRole('link', { name: 'Add to Chrome' })
  ).toHaveAttribute('href', 'https://chromewebstore.google.com/detail/x')
})

it('ticks sign-in for a signed-in new user and never enables learning mode itself', async () => {
  signedIn()
  installExtension()
  renderGuide(true)

  await waitFor(() =>
    expect(within(step('Sign in')).getByLabelText('Done')).toBeInTheDocument()
  )
  expect(screen.getByText('Pin the Catglish icon')).toBeInTheDocument()
  expect(
    screen.getByRole('region', { name: 'Sample article' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
  ).toBeInTheDocument()
  expect(sendMessage).toHaveBeenCalledWith(
    'test-ext-id',
    { type: 'enx:status' },
    expect.any(Function)
  )
  expect(sendMessage).not.toHaveBeenCalledWith(
    'test-ext-id',
    expect.objectContaining({ type: 'enx:enable-reader' }),
    expect.any(Function)
  )
})

it('ticks the pin step from enx:status', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  renderGuide()

  await waitFor(() =>
    expect(
      within(step('Pin the Catglish icon')).getByLabelText('Done')
    ).toBeInTheDocument()
  )
})

it('lets the user skip pinning', async () => {
  signedIn()
  installExtension()
  renderGuide()

  fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))

  expect(
    within(step('Pin the Catglish icon')).getByLabelText('Skipped')
  ).toBeInTheDocument()
})

const statusCalls = () =>
  sendMessage.mock.calls.filter(([, message]) => message.type === 'enx:status')
    .length

const settle = () => new Promise((resolve) => setTimeout(resolve, POLL_MS * 5))

it('keeps asking the extension for its shortcut after a signed-in user skips pinning', async () => {
  signedIn()
  installExtension()
  renderGuide()

  fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
  await settle()
  const afterSkip = statusCalls()
  await settle()

  expect(statusCalls()).toBeGreaterThan(afterSkip)
})

it('advances a signed-out visitor from Pin to Turn on Catglish when the toolbar status changes', async () => {
  installExtension()
  renderGuide()

  await screen.findByRole('button', { name: 'Skip' })
  expect(step('Pin the Catglish icon')).toHaveAttribute('aria-current', 'step')
  expect(
    screen.getByRole('img', { name: /Chrome toolbar/ })
  ).toBeInTheDocument()
  sendMessage.mockImplementation((_id, _message, cb) =>
    cb({ ok: true, isOnToolbar: true })
  )

  await waitFor(() =>
    expect(step('Turn on Catglish')).toHaveAttribute('aria-current', 'step')
  )
  expect(
    within(step('Pin the Catglish icon')).getByLabelText('Done')
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument()
  expect(
    screen.queryByRole('img', { name: /Chrome toolbar/ })
  ).not.toBeInTheDocument()
})

it('advances a signed-out visitor to Turn on Catglish and keeps polling for the shortcut after skipping Pin', async () => {
  installExtension()
  renderGuide()

  fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
  await waitFor(() =>
    expect(step('Turn on Catglish')).toHaveAttribute('aria-current', 'step')
  )
  expect(
    within(step('Pin the Catglish icon')).getByLabelText('Skipped')
  ).toBeInTheDocument()
  await settle()
  const afterSkip = statusCalls()
  await settle()
  expect(statusCalls()).toBeGreaterThan(afterSkip)
})

it('refreshes the shortcut hint for a signed-out visitor without remounting', async () => {
  let shortcut: unknown = { bound: true, key: 'Alt+C' }
  sendMessage = jest.fn((_id, _message, cb) =>
    cb({ ok: true, isOnToolbar: true, shortcut })
  )
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage },
  }
  renderGuide()
  expect(await screen.findByText('Or press Alt+C')).toBeInTheDocument()
  shortcut = { bound: true, key: 'Alt+X' }
  expect(await screen.findByText('Or press Alt+X')).toBeInTheDocument()
  shortcut = { bound: false }
  await waitFor(() =>
    expect(screen.queryByText(/Or press/)).not.toBeInTheDocument()
  )
})

describe('setup status on the finished view (ADR-047 #873)', () => {
  const failStatus = () => {
    sendMessage = jest.fn((_id, _message, cb) => cb(undefined))
    ;(global as unknown as { chrome?: unknown }).chrome = {
      runtime: { sendMessage },
    }
  }

  const finishedUser = () => {
    signedIn()
    mockOverview.mockResolvedValue(overview(12))
  }

  const statusRows = () =>
    screen.getAllByRole('listitem').filter((row) => row.closest('ol'))

  it('shows three ticks above "You\'re all set" when installed and pinned', async () => {
    finishedUser()
    installExtension({ isOnToolbar: true })
    const { container } = renderGuide()

    const heading = await screen.findByRole('heading', {
      name: "You're all set",
    })
    await screen.findByText('Catglish icon pinned')
    expect(statusRows().map((row) => row.textContent)).toEqual([
      'Catglish extension installed',
      'Catglish icon pinned',
      'Signed in',
    ])
    for (const row of statusRows()) {
      expect(within(row).getByLabelText('Done')).toBeInTheDocument()
    }
    const list = container.querySelector('ol') as HTMLElement
    expect(
      list.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(container.querySelector('[aria-current]')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to your dashboard' })
    ).toBeInTheDocument()
  })

  it('expands the install detail despite a stale extension stamp when the status request fails, then ticks it once the extension answers', async () => {
    finishedUser()
    document.documentElement.dataset.enxExtension = '1.0.0'
    failStatus()
    renderGuide()

    await screen.findByRole('heading', { name: "You're all set" })
    const install = await waitFor(() => step('Add Catglish to Chrome'))
    expect(install).toHaveAttribute('aria-current', 'step')
    expect(
      within(install).getByRole('link', {
        name: 'Install manually from a ZIP file',
      })
    ).toHaveAttribute('href', '/help/install/offline')
    expect(within(step('Signed in')).getByLabelText('Done')).toBeInTheDocument()

    installExtension({ isOnToolbar: true })
    await waitFor(() =>
      expect(
        within(step('Catglish extension installed')).getByLabelText('Done')
      ).toBeInTheDocument()
    )
    expect(
      screen.queryByRole('link', { name: 'Install manually from a ZIP file' })
    ).not.toBeInTheDocument()
  })

  it('offers Add to Chrome in the install detail when the store link is set', async () => {
    setRuntimeEnv({
      ENX_EXTENSION_ID: 'test-ext-id',
      ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/x',
    })
    finishedUser()
    failStatus()
    renderGuide()

    await screen.findByRole('heading', { name: "You're all set" })
    expect(
      within(step('Add Catglish to Chrome')).getByRole('link', {
        name: 'Add to Chrome',
      })
    ).toHaveAttribute('href', 'https://chromewebstore.google.com/detail/x')
  })

  it('expands the pin detail without a Skip when the icon is not pinned', async () => {
    finishedUser()
    installExtension()
    renderGuide()

    await screen.findByRole('heading', { name: "You're all set" })
    const pin = await waitFor(() => step('Pin the Catglish icon'))
    expect(pin).toHaveAttribute('aria-current', 'step')
    expect(
      within(pin).getByRole('img', { name: /Chrome toolbar/ })
    ).toBeInTheDocument()
    expect(within(pin).queryByRole('button')).not.toBeInTheDocument()
    expect(
      within(step('Catglish extension installed')).getByLabelText('Done')
    ).toBeInTheDocument()
    expect(within(step('Signed in')).getByLabelText('Done')).toBeInTheDocument()
  })

  it('lets the user expand and collapse the skipped pin detail on the finished view', async () => {
    signedIn()
    installExtension()
    mockOverview
      .mockResolvedValueOnce(overview(0))
      .mockResolvedValue(overview(1))
    document.documentElement.setAttribute('data-enx-learning', 'on')
    renderGuide()

    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    await screen.findByRole('heading', { name: "You're all set" })
    const toggle = await screen.findByRole('button', {
      name: 'Pin the Catglish icon',
    })
    const pin = toggle.closest('li')!
    expect(pin).not.toHaveAttribute('aria-current')
    expect(within(pin).getByLabelText('Skipped')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(pin).queryByRole('img')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(pin).getByRole('img', { name: /Chrome toolbar/ })
    ).toBeInTheDocument()
    expect(
      within(pin).queryByRole('button', { name: 'Skip' })
    ).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(pin).queryByRole('img')).not.toBeInTheDocument()
  })

  it('remembers a skipped pin on a later Check setup visit', async () => {
    signedIn()
    installExtension()
    const firstVisit = renderGuide()
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    firstVisit.unmount()

    finishedUser()
    renderGuide()
    await screen.findByRole('heading', { name: "You're all set" })
    const toggle = await screen.findByRole('button', {
      name: 'Pin the Catglish icon',
    })
    const pin = toggle.closest('li')!
    expect(within(pin).getByLabelText('Skipped')).toBeInTheDocument()
    expect(pin).not.toHaveAttribute('aria-current')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(pin).queryByRole('img')).not.toBeInTheDocument()
  })

  it('shows the checking status, not a guess, until the extension answers', async () => {
    finishedUser()
    ;(global as unknown as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: jest.fn() },
    }
    renderGuide()

    await screen.findByRole('heading', { name: "You're all set" })
    expect(
      screen.getByRole('status', { name: 'Checking extension' })
    ).toHaveTextContent('Checking extension…')
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument()
    expect(screen.queryByText('Add Catglish to Chrome')).not.toBeInTheDocument()
  })

  it('keeps checking, so disabling the extension expands the install detail without a reload', async () => {
    finishedUser()
    installExtension({ isOnToolbar: true })
    renderGuide()

    await screen.findByText('Catglish extension installed')
    const onArrival = statusCalls()
    await act(settle)
    expect(statusCalls()).toBeGreaterThan(onArrival)
    failStatus()

    await waitFor(() =>
      expect(step('Add Catglish to Chrome')).toHaveAttribute(
        'aria-current',
        'step'
      )
    )
  })
})

it('still counts the extension stamp as installed for a user mid-onboarding', async () => {
  signedIn()
  document.documentElement.dataset.enxExtension = '1.0.0'
  sendMessage = jest.fn((_id, _message, cb) => cb(undefined))
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage },
  }
  renderGuide()

  await waitFor(() =>
    expect(
      within(step('Catglish extension installed')).getByLabelText('Done')
    ).toBeInTheDocument()
  )
  expect(screen.queryByText('Add Catglish to Chrome')).not.toBeInTheDocument()
})

it('ticks "Read with Catglish" when the extension marks the page', async () => {
  signedIn()
  installExtension()
  renderGuide()

  const enable = await screen.findByText('Turn on Catglish')
  expect(
    within(enable.closest('li') as HTMLElement).queryByLabelText('Done')
  ).not.toBeInTheDocument()

  act(() => {
    document.documentElement.setAttribute('data-enx-learning', 'on')
  })

  await waitFor(() =>
    expect(
      within(step('Turn on Catglish')).getByLabelText('Done')
    ).toBeInTheDocument()
  )
})

it('resumes legacy setup and finishes once learning mode is on and a word is looked up, and records it', async () => {
  signedIn()
  // Not pinned and not skipped: pinning never gates finishing.
  installExtension()
  mockPreferences.mockResolvedValue(preferences(true, 'unset'))
  mockUpdatePreferences.mockResolvedValue(preferences(true, 'completed'))
  // New user on arrival; the lookup lands while they are on the page.
  mockOverview.mockResolvedValueOnce(overview(0)).mockResolvedValue(overview(1))
  document.documentElement.setAttribute('data-enx-learning', 'on')
  renderGuide(true)

  expect(
    await screen.findByRole('heading', { name: "You're all set" })
  ).toBeInTheDocument()
  expect(mockUpdatePreferences).toHaveBeenCalledWith({
    onboardingCompleted: true,
    onboardingOutcome: 'completed',
  })
  expect(
    screen.getByRole('region', { name: 'Sample article' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
  ).toBeInTheDocument()
  // A new user who just finished stays here, even though they arrived from
  // an install and now have a lookup.
  expect(replace).not.toHaveBeenCalled()
  fireEvent.click(
    within(screen.getByRole('banner')).getByRole('link', { name: /^Catglish/ })
  )
  await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
  expect(mockUpdatePreferences).toHaveBeenCalledTimes(1)
})

it('stays finished when learning mode is turned off afterwards', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  mockOverview.mockResolvedValueOnce(overview(0)).mockResolvedValue(overview(1))
  document.documentElement.setAttribute('data-enx-learning', 'on')
  renderGuide()

  await screen.findByRole('heading', { name: "You're all set" })
  // Async act: the attribute change reaches React through a MutationObserver
  // callback, which runs after the synchronous part of act has returned.
  await act(async () => {
    document.documentElement.removeAttribute('data-enx-learning')
  })

  await act(() => new Promise((resolve) => setTimeout(resolve, POLL_MS * 3)))
  expect(
    screen.getByRole('heading', { name: "You're all set" })
  ).toBeInTheDocument()
})

it('tries once more when recording the finish fails', async () => {
  signedIn()
  installExtension()
  mockOverview.mockResolvedValueOnce(overview(0)).mockResolvedValue(overview(1))
  mockUpdatePreferences
    .mockResolvedValueOnce({ success: false, error: 'Network error' })
    .mockResolvedValue(preferences(true))
  document.documentElement.setAttribute('data-enx-learning', 'on')
  renderGuide()

  await screen.findByRole('heading', { name: "You're all set" })
  await waitFor(() => expect(mockUpdatePreferences).toHaveBeenCalledTimes(2))
})

it('resumes steps on a later visit in the same session after "Skip setup"', async () => {
  signedIn()
  installExtension()
  mockPreferences.mockResolvedValue(preferences(false, 'unset'))
  // Like the server: once written, the flag reads back as set.
  mockUpdatePreferences.mockImplementation(async () => {
    mockPreferences.mockResolvedValue(preferences(true, 'skipped'))
    return preferences(true, 'skipped')
  })
  const client = newClient()
  const first = renderGuide(false, client)

  fireEvent.click(await screen.findByRole('button', { name: 'Skip setup' }))
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app'))
  expect(mockUpdatePreferences).toHaveBeenCalledWith({
    onboardingCompleted: true,
    onboardingOutcome: 'skipped',
  })
  first.unmount()
  const dashboard = render(
    <QueryClientProvider client={client}>
      <AppHome />
    </QueryClientProvider>
  )
  expect(await screen.findByText('Dashboard setup')).toBeInTheDocument()
  expect(replace).not.toHaveBeenCalledWith('/welcome')
  dashboard.unmount()

  renderGuide(false, client)

  expect(
    await screen.findByRole('button', { name: 'Skip setup' })
  ).toBeInTheDocument()
})

it('keeps the dashboard open after skipping while an older preferences read is pending', async () => {
  signedIn()
  installExtension()
  mockUpdatePreferences.mockResolvedValue(preferences(true, 'skipped'))
  const client = newClient()
  let resolveOldRead!: (value: ReturnType<typeof preferences>) => void
  mockPreferences
    .mockResolvedValueOnce(preferences(false, 'unset'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOldRead = resolve
        })
    )
    .mockImplementation(() => new Promise(() => {}))
  const first = renderGuide(false, client)
  await screen.findByRole('region', { name: 'Sample article' })
  void client.refetchQueries({ queryKey: ['preferences'] })
  await waitFor(() => expect(mockPreferences).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app'))
  first.unmount()
  render(
    <QueryClientProvider client={client}>
      <AppHome />
    </QueryClientProvider>
  )
  await act(async () => {
    resolveOldRead(preferences(false, 'unset'))
  })
  expect(await screen.findByText('Dashboard setup')).toBeInTheDocument()
  expect(replace).not.toHaveBeenCalledWith('/welcome')
})

it('shows a returning user who opens /welcome the finished page with recommended sites', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  mockOverview.mockResolvedValue(overview(12))
  renderGuide(false)

  expect(
    await screen.findByRole('heading', { name: "You're all set" })
  ).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /Standard Ebooks/ })).toHaveAttribute(
    'target',
    '_blank'
  )
  expect(screen.queryByText('Pin the Catglish icon')).not.toBeInTheDocument()
  expect(
    screen.getByRole('region', { name: 'Sample article' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('heading', { name: 'The Quiet Power of a Short Walk' })
  ).toBeInTheDocument()
})

it('recommends Standard Ebooks, not BBC News or Wikipedia, once finished', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  mockOverview.mockResolvedValue(overview(12))
  renderGuide(false)

  await screen.findByRole('heading', { name: "You're all set" })
  expect(screen.getByRole('link', { name: /Standard Ebooks/ })).toHaveAttribute(
    'href',
    expect.stringMatching(/^https:\/\/standardebooks\.org\//)
  )
  expect(
    screen.queryByRole('link', { name: /BBC News/ })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: /Wikipedia/ })
  ).not.toBeInTheDocument()
})

it.each([true, false])(
  'keeps a completed account on Welcome (fromInstall=%s)',
  async (fromInstall) => {
    signedIn()
    installExtension()
    mockPreferences.mockResolvedValue(preferences(true, 'completed'))
    renderGuide(fromInstall)

    await screen.findByRole('heading', { name: "You're all set" })
    expect(replace).not.toHaveBeenCalled()
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  }
)

describe.each([true, false])(
  'sign-in transition (fromInstall=%s)',
  (fromInstall) => {
    it.each([
      ['completed', 0, "You're all set"],
      ['unset', 3, "You're all set"],
      ['unset', 0, 'Turn on Catglish'],
    ] as const)(
      'shows the account setup state for %s with %s lookups',
      async (outcome, total, expected) => {
        installExtension({ isOnToolbar: true })
        sendMessage.mockImplementation((_id, _message, cb) =>
          cb({
            ok: true,
            isOnToolbar: true,
            requiresSignInForLearningMode: true,
          })
        )
        mockPreferences.mockResolvedValue(
          preferences(outcome === 'completed', outcome)
        )
        mockOverview.mockResolvedValue(overview(total))
        const client = newClient()
        const tree = () => (
          <QueryClientProvider client={client}>
            <WelcomeGuide fromInstall={fromInstall} pollMs={POLL_MS} />
          </QueryClientProvider>
        )
        const { rerender } = render(tree())
        await waitFor(() =>
          expect(screen.getByRole('link', { name: 'Sign in' })).toHaveClass(
            'bg-brand'
          )
        )
        signedIn()
        rerender(tree())
        await screen.findByText(expected)
        expect(
          screen.queryByRole('link', { name: 'Create free account' })
        ).not.toBeInTheDocument()
        expect(
          screen.getByRole('region', { name: 'Sample article' })
        ).toBeInTheDocument()
        expect(
          await screen.findByRole('heading', { name: 'Something to read' })
        ).toBeInTheDocument()
        expectWelcomeChoicesWithoutNavigation()
      }
    )
  }
)

it.each(['preferences', 'stats'])(
  'offers Skip setup without the article while %s is loading',
  async (pending) => {
    signedIn()
    installExtension()
    const request = pending === 'preferences' ? mockPreferences : mockOverview
    request.mockReturnValue(new Promise(() => {}))
    renderGuide()

    expect(
      await screen.findByRole('button', { name: 'Skip setup' })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Sample article' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'The Quiet Power of a Short Walk' })
    ).not.toBeInTheDocument()
  }
)

const SKIP_NOTE = 'You can finish it later from your dashboard.'

it('records "Skip setup" and goes to /app', async () => {
  signedIn()
  installExtension()
  renderGuide()

  await screen.findByRole('region', { name: 'Sample article' })
  expect(screen.getByText(SKIP_NOTE)).toHaveClass('text-muted-foreground')
  fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))

  await waitFor(() =>
    expect(mockUpdatePreferences).toHaveBeenCalledWith({
      onboardingCompleted: true,
    })
  )
  expect(push).toHaveBeenCalledWith('/app')
})

it('leaves for Home when saving the skip fails', async () => {
  signedIn()
  installExtension()
  mockUpdatePreferences.mockRejectedValueOnce(new Error('Network error'))
  renderGuide()
  fireEvent.click(await screen.findByRole('button', { name: 'Skip setup' }))
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app'))
})

it.each(['preferences', 'stats'])(
  'records "Skip setup", notes the dashboard and goes to /app while %s is loading',
  async (pending) => {
    signedIn()
    installExtension()
    const resolvePreferences = pendingAccountRead(pending)
    renderGuide()

    await screen.findByText('Loading…')
    expect(screen.getByText(SKIP_NOTE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))

    resolvePreferences()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app'))
    expect(mockUpdatePreferences).toHaveBeenCalledWith({
      onboardingCompleted: true,
      ...(pending === 'preferences' ? { onboardingOutcome: 'skipped' } : {}),
    })
  }
)

it.each([
  ['signed out', { isLoaded: true, isSignedIn: false, subject: null }],
  [
    'authentication is unresolved',
    { isLoaded: false, isSignedIn: false, subject: null },
  ],
])(
  'sends "Skip setup" home without writing anything or a note when %s',
  async (_state, auth) => {
    mockAuth.mockReturnValue(auth)
    await act(async () => {
      renderGuide()
    })

    expect(screen.queryByText(SKIP_NOTE)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))

    await waitFor(() => expect(push).toHaveBeenCalledWith('/'))
    expect(push).not.toHaveBeenCalledWith('/app')
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  }
)

it('shows a checking status while extension detection is pending, without guessing the install state', async () => {
  signedIn()
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage: jest.fn() },
  }
  renderGuide()
  expect(
    await screen.findByRole('status', { name: 'Checking extension' })
  ).toHaveTextContent('Checking extension…')
  expect(
    screen.queryByRole('link', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByText('Catglish extension installed')
  ).not.toBeInTheDocument()
})

it('rechecks after installation and replaces the install link with the completed status', async () => {
  signedIn()
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL:
      'https://chromewebstore.google.com/detail/catglish',
  })
  renderGuide()
  await screen.findByRole('link', { name: 'Add to Chrome' })
  installExtension()
  expect(
    await screen.findByText('Catglish extension installed')
  ).toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: 'Add to Chrome' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Next: finish setup' })
  ).not.toBeInTheDocument()
})

it('offers manual installation and the caution note beside the missing-extension store button', async () => {
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/x',
  })
  renderGuide()
  await screen.findByRole('link', { name: 'Add to Chrome' })
  expect(
    screen.getByText(/With Enhanced protection enabled, Chrome may show/)
  ).toHaveTextContent('To proceed, select “Continue to install”.')
  expect(
    screen.getByRole('link', { name: 'Install manually from a ZIP file' })
  ).toHaveAttribute('href', '/help/install/offline')
  expect(
    screen.getByRole('link', { name: 'Install manually from a ZIP file' })
  ).toHaveAttribute('target', '_blank')
})

it('removes installation guidance once the extension is detected', async () => {
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: 'https://chromewebstore.google.com/detail/x',
  })
  renderGuide()
  await screen.findByRole('link', { name: 'Install manually from a ZIP file' })
  installExtension()
  await waitFor(() =>
    expect(
      screen.queryByRole('link', { name: 'Install manually from a ZIP file' })
    ).not.toBeInTheDocument()
  )
  expect(
    screen.queryByText(/With Enhanced protection enabled/)
  ).not.toBeInTheDocument()
})

it.each([
  ['Add Catglish to Chrome', false, false, false, false],
  ['Pin the Catglish icon', true, false, false, false],
  ['Turn on Catglish', true, true, true, false],
  ['Click any word in the article', true, true, true, true],
] as const)(
  'marks only %s as the current step',
  async (title, installed, pinned, authenticated, learning) => {
    if (installed) installExtension({ isOnToolbar: pinned })
    if (authenticated) signedIn()
    if (learning)
      document.documentElement.setAttribute('data-enx-learning', 'on')
    const { container } = renderGuide()
    await waitFor(() =>
      expect(container.querySelectorAll('[aria-current="step"]')).toHaveLength(
        1
      )
    )
    const current = step(title)
    expect(current).toHaveAttribute('aria-current', 'step')
    expect(
      within(current).getByLabelText('Current step').querySelector('svg')
    ).toHaveClass('lucide-circle-dot', 'text-brand')
    expect(within(current).getByText(title, { selector: 'p' })).toHaveClass(
      'font-medium',
      'text-foreground'
    )
    for (const row of container.querySelectorAll('ol > li')) {
      if (row !== current) expect(row).not.toHaveAttribute('aria-current')
    }
  }
)

it('expands enable, then moves the detail and marker to look-up when enabled', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  const { container } = renderGuide()
  const chip = await screen.findByText('Read with Catglish', {
    selector: 'span',
  })
  expect(chip.closest('p')).toHaveTextContent(
    'then press the Read with Catglish button.'
  )
  const lookup = step('Click any word in the article')
  expect(
    within(lookup).getByLabelText('To do').querySelector('svg')
  ).toHaveClass('lucide-circle', 'text-muted-foreground')
  expect(within(lookup).getByText('Click any word in the article')).toHaveClass(
    'text-muted-foreground'
  )
  expect(within(lookup).queryByText(/Try any word/)).not.toBeInTheDocument()

  act(() => document.documentElement.setAttribute('data-enx-learning', 'on'))
  await waitFor(() => expect(lookup).toHaveAttribute('aria-current', 'step'))
  expect(container.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
  expect(
    within(step('Turn on Catglish')).getByLabelText('Done').querySelector('svg')
  ).toHaveClass('lucide-check', 'text-brand')
  expect(
    screen.queryByText(/Click the Catglish icon in your toolbar, then/)
  ).not.toBeInTheDocument()
  expect(
    within(lookup).getByText('Try any word in the article on the right →')
  ).toBeInTheDocument()
  expect(
    within(lookup).getByText('Try any word in the article below ↓')
  ).toBeInTheDocument()
})

it('records skipped before leaving unfinished steps through the secondary dashboard link', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  mockPreferences.mockResolvedValue(preferences(false, 'unset'))
  renderGuide()
  const dashboard = await screen.findByRole('link', {
    name: 'Go to your dashboard',
  })
  expect(dashboard).toHaveClass('border', 'bg-background')
  expect(dashboard).not.toHaveClass('bg-brand')
  expectWelcomeChoicesWithoutNavigation()
  // jsdom cannot open a new tab on a modified click.
  dashboard.setAttribute('target', '_blank')
  for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
    expect(fireEvent.click(dashboard, { [modifier]: true })).toBe(true)
    expectWelcomeChoicesWithoutNavigation()
  }
  dashboard.removeAttribute('target')
  expect(fireEvent.click(dashboard)).toBe(false)
  await waitFor(() => expect(push).toHaveBeenCalledWith('/app'))
  expect(mockUpdatePreferences).toHaveBeenCalledWith({
    onboardingCompleted: true,
    onboardingOutcome: 'skipped',
  })
})

it('ends the finished view with a brand dashboard link and decorative arrow', async () => {
  signedIn()
  mockOverview.mockResolvedValue(overview(12))
  renderGuide(false)
  await screen.findByRole('heading', { name: "You're all set" })
  const dashboard = screen.getByRole('link', {
    name: 'Go to your dashboard',
  })
  expect(dashboard).toHaveAttribute('href', '/app')
  expect(dashboard).toHaveClass('bg-brand', 'text-brand-foreground')
  expect(dashboard.lastElementChild).toHaveClass('lucide-arrow-right')
  expect(dashboard.lastElementChild).toHaveAttribute('aria-hidden', 'true')
  expect(dashboard.nextElementSibling).toBeNull()
})

it('marks completion before the unchanged heading with a decorative brand check', async () => {
  signedIn()
  mockOverview.mockResolvedValue(overview(12))
  renderGuide(false)
  const heading = await screen.findByRole('heading', {
    name: "You're all set",
  })
  expect(heading.firstElementChild).toHaveClass(
    'lucide-circle-check',
    'text-brand'
  )
  expect(heading.firstElementChild).toHaveAttribute('aria-hidden', 'true')
})

it('announces a new tab and shows a decorative up-right arrow for every recommended site', async () => {
  signedIn()
  mockOverview.mockResolvedValue(overview(12))
  renderGuide(false)
  await screen.findByRole('heading', { name: "You're all set" })
  for (const name of [
    'InfoQ',
    'Anthropic News',
    'The Guardian',
    'AP News',
    'NPR',
    'Standard Ebooks',
  ]) {
    const link = screen.getByRole('link', {
      name: `${name} (opens in a new tab)`,
    })
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveClass('text-brand')
    expect(link.querySelector('svg')).toHaveClass('lucide-arrow-up-right')
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  }
})

it('has no current step after the guide is finished', async () => {
  signedIn()
  installExtension({ isOnToolbar: true })
  mockOverview.mockResolvedValue(overview(1))
  const { container } = renderGuide()
  await screen.findByRole('heading', { name: "You're all set" })
  await screen.findByText('Catglish icon pinned')
  expect(container.querySelector('[aria-current]')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Current step')).not.toBeInTheDocument()
})

describe.each(['enable', 'finished'])(
  'Read with Catglish instructions on %s',
  (view) => {
    beforeEach(() => {
      signedIn()
      if (view === 'finished') mockOverview.mockResolvedValue(overview(12))
      installExtension({ isOnToolbar: true })
    })

    it('names the button with a decorative icon chip', async () => {
      renderGuide()
      const chip = await screen.findByText('Read with Catglish', {
        selector: 'span',
      })
      expect(chip.closest('p')).toHaveTextContent(
        'then press the Read with Catglish button.'
      )
      expect(chip.querySelector('svg')).toHaveClass(
        'lucide-mouse-pointer-click'
      )
      expect(chip.closest('button, a, [role=button], [role=link]')).toBeNull()
      expect(chip.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      if (view === 'enable') {
        expect(
          screen.getByRole('img', { name: /popup.*Read with Catglish/i })
        ).toBeInTheDocument()
      }
    })

    it.each([
      ['unbound', { bound: false }],
      ['not reported', undefined],
      ['null', null],
      ['wrong bound type', { bound: 'true', key: 'Alt+C' }],
      ['missing key', { bound: true }],
      ['wrong key type', { bound: true, key: 42 }],
      ['empty key', { bound: true, key: '' }],
      ['blank key', { bound: true, key: '  ' }],
    ])('hides the shortcut hint when %s', async (_label, shortcut) => {
      sendMessage.mockImplementation((_id, _message, cb) =>
        cb({
          ok: true,
          isOnToolbar: true,
          shortcut,
        })
      )
      renderGuide()
      await screen.findByText('Read with Catglish', { selector: 'span' })
      expect(screen.queryByText(/Or press/)).not.toBeInTheDocument()
    })

    it('refreshes and hides the reported shortcut without remounting', async () => {
      let shortcut: unknown = { bound: true, key: 'Alt+C' }
      let gone = false
      sendMessage.mockImplementation((_id, _message, cb) =>
        cb(
          gone
            ? undefined
            : {
                ok: true,
                isOnToolbar: true,
                shortcut,
              }
        )
      )
      renderGuide()
      expect(await screen.findByText('Or press Alt+C')).toBeInTheDocument()
      shortcut = { bound: true, key: 'Alt+X' }
      expect(await screen.findByText('Or press Alt+X')).toBeInTheDocument()
      expect(screen.queryByText('Or press Alt+C')).not.toBeInTheDocument()
      shortcut = { bound: false }
      await waitFor(() =>
        expect(screen.queryByText(/Or press/)).not.toBeInTheDocument()
      )
      shortcut = { bound: true, key: 'Alt+C' }
      await screen.findByText('Or press Alt+C')
      shortcut = undefined
      await waitFor(() =>
        expect(screen.queryByText(/Or press/)).not.toBeInTheDocument()
      )
      shortcut = { bound: true, key: 'Alt+C' }
      await screen.findByText('Or press Alt+C')
      gone = true
      await waitFor(() =>
        expect(screen.queryByText(/Or press/)).not.toBeInTheDocument()
      )
    })
  }
)

describe('try a lookup before creating an account (ADR-095)', () => {
  const TRIED_KEY = 'enx.onboarding.tried'
  const accountRow = () => step('Create your free account')
  const createLink = () =>
    within(accountRow()).getByRole('link', { name: 'Create free account' })

  it('ticks both try items and makes the account step current once both marks are seen', async () => {
    installExtension({ isOnToolbar: true })
    renderGuide()
    await screen.findByRole('region', { name: 'Sample article' })
    expect(step('Turn on Catglish')).toHaveAttribute('aria-current', 'step')

    act(() => setMarks({ learning: true }))
    await waitFor(() =>
      expect(
        within(step('Click any word in the article')).getByLabelText(
          'Current step'
        )
      ).toBeInTheDocument()
    )
    act(() => setMarks({ learning: true, lookedUp: true }))
    await waitFor(() =>
      expect(accountRow()).toHaveAttribute('aria-current', 'step')
    )
    expect(within(accountRow()).getByLabelText('Current step')).toBeVisible()
    expect(createLink().className).toMatch(/bg-brand/)
    expect(
      within(step('Turn on Catglish')).getByLabelText('Done')
    ).toBeInTheDocument()
    expect(
      within(step('Click any word in the article')).getByLabelText('Done')
    ).toBeInTheDocument()

    // Turning learning mode off leaves both ticked.
    act(() => setMarks({ lookedUp: true }))
    await waitFor(() =>
      expect(accountRow()).toHaveAttribute('aria-current', 'step')
    )
    expect(
      within(step('Turn on Catglish')).getByLabelText('Done')
    ).toBeInTheDocument()
    expect(sessionStorage.getItem(TRIED_KEY)).toBe('true')
    expect(mockOverview).not.toHaveBeenCalled()
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it('keeps both ticks on this page when session storage is unavailable', async () => {
    installExtension({ isOnToolbar: true })
    const set = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('blocked')
      })
    const get = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('blocked')
      })
    try {
      setMarks({ learning: true, lookedUp: true })
      renderGuide()
      await screen.findByRole('region', { name: 'Sample article' })
      act(() => setMarks({}))
      await waitFor(() =>
        expect(accountRow()).toHaveAttribute('aria-current', 'step')
      )
      expect(
        within(step('Click any word in the article')).getByLabelText('Done')
      ).toBeInTheDocument()
    } finally {
      set.mockRestore()
      get.mockRestore()
    }
  })

  it('shows the account entries beside the checking status while detection is pending', async () => {
    ;(global as unknown as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: jest.fn() },
    }
    renderGuide()
    await screen.findByRole('status', { name: 'Checking extension' })
    const create = screen.getByRole('link', { name: 'Create free account' })
    expect(create.className).not.toMatch(/bg-brand/)
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?redirect_url=%2Fwelcome'
    )
  })

  it('hides both account links while authentication is unresolved', async () => {
    mockAuth.mockReturnValue({
      isLoaded: false,
      isSignedIn: false,
      subject: null,
    })
    installExtension({ isOnToolbar: true })
    await act(async () => {
      renderGuide()
    })
    expect(
      screen.queryByRole('link', { name: 'Create free account' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Sign in' })
    ).not.toBeInTheDocument()
  })

  it('keeps ?src=install in both redirects on an early account row', async () => {
    installExtension()
    renderGuide(true)
    await screen.findByText('Catglish extension installed')
    expect(createLink()).toHaveAttribute(
      'href',
      '/sign-up?redirect_url=%2Fwelcome%3Fsrc%3Dinstall'
    )
    expect(
      within(accountRow()).getByRole('link', { name: 'Sign in' })
    ).toHaveAttribute(
      'href',
      '/sign-in?redirect_url=%2Fwelcome%3Fsrc%3Dinstall'
    )
  })

  it('finishes a signed-in new user with saved try progress, zero lookups and no marks, writing once', async () => {
    sessionStorage.setItem(TRIED_KEY, 'true')
    signedIn()
    installExtension({ isOnToolbar: true })
    renderGuide()
    await screen.findByRole('heading', { name: "You're all set" })
    await waitFor(() => expect(mockUpdatePreferences).toHaveBeenCalledTimes(1))
    expect(mockUpdatePreferences).toHaveBeenCalledWith({
      onboardingCompleted: true,
    })
    await waitFor(() => expect(sessionStorage.getItem(TRIED_KEY)).toBeNull())
    expect(mockUpdatePreferences).toHaveBeenCalledTimes(1)
  })

  it('does not finish a signed-in user with zero lookups and no saved progress', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    renderGuide()
    await screen.findByText('Turn on Catglish')
    expect(
      screen.queryByRole('heading', { name: "You're all set" })
    ).not.toBeInTheDocument()
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it('finishes a signed-in new user through the page marks alone', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    setMarks({ learning: true, lookedUp: true })
    renderGuide()
    await screen.findByRole('heading', { name: "You're all set" })
    await waitFor(() => expect(mockUpdatePreferences).toHaveBeenCalledTimes(1))
    const calls = mockOverview.mock.calls.length
    await act(() => new Promise((resolve) => setTimeout(resolve, POLL_MS * 3)))
    expect(mockOverview).toHaveBeenCalledTimes(calls)
  })

  it('clears saved progress for a returning account on Welcome', async () => {
    sessionStorage.setItem(TRIED_KEY, 'true')
    signedIn()
    installExtension()
    mockOverview.mockResolvedValue(overview(5))
    renderGuide(true)
    await screen.findByRole('heading', { name: "You're all set" })
    expect(replace).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(TRIED_KEY)).toBeNull()
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it('does not count the page mark as account history for a returning check', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    setMarks({ lookedUp: true })
    renderGuide(true)
    await screen.findByText('Turn on Catglish')
    expect(replace).not.toHaveBeenCalled()
  })

  it('restores both ticks on a fresh signed-out load after the guide saved progress', async () => {
    installExtension({ isOnToolbar: true })
    setMarks({ learning: true, lookedUp: true })
    const first = renderGuide()
    await waitFor(() => expect(sessionStorage.getItem(TRIED_KEY)).toBe('true'))
    first.unmount()
    setMarks({})
    renderGuide()
    await waitFor(() =>
      expect(accountRow()).toHaveAttribute('aria-current', 'step')
    )
    expect(
      within(step('Turn on Catglish')).getByLabelText('Done')
    ).toBeInTheDocument()
    expect(
      within(step('Click any word in the article')).getByLabelText('Done')
    ).toBeInTheDocument()
  })

  it('does not finish or write when auth drops after the steps landing locked', async () => {
    signedIn()
    installExtension({ isOnToolbar: true })
    const client = newClient()
    const tree = () => (
      <QueryClientProvider client={client}>
        <WelcomeGuide fromInstall={false} pollMs={POLL_MS} />
      </QueryClientProvider>
    )
    const { rerender } = render(tree())
    await screen.findByText('Turn on Catglish')
    mockAuth.mockReturnValue({
      isLoaded: true,
      isSignedIn: false,
      subject: null,
    })
    rerender(tree())
    act(() => setMarks({ learning: true, lookedUp: true }))
    await screen.findByRole('link', { name: 'Create free account' })
    await act(async () => {
      await settle()
    })
    expect(
      screen.queryByRole('heading', { name: "You're all set" })
    ).not.toBeInTheDocument()
    expect(mockUpdatePreferences).not.toHaveBeenCalled()
  })

  it('keeps saved progress while the completion write is pending and clears it on success after unmount', async () => {
    sessionStorage.setItem(TRIED_KEY, 'true')
    signedIn()
    installExtension({ isOnToolbar: true })
    let resolveWrite: (value: unknown) => void = () => {}
    mockUpdatePreferences.mockReturnValue(
      new Promise((resolve) => {
        resolveWrite = resolve
      })
    )
    const { unmount } = renderGuide()
    await waitFor(() => expect(mockUpdatePreferences).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem(TRIED_KEY)).toBe('true')
    unmount()
    expect(sessionStorage.getItem(TRIED_KEY)).toBe('true')
    await act(async () => {
      resolveWrite(preferences(true))
    })
    await waitFor(() => expect(sessionStorage.getItem(TRIED_KEY)).toBeNull())
  })
})

it.each([false, true])(
  'preserves the sample while account history loads (install=%s)',
  async (fromInstall) => {
    installExtension({ isOnToolbar: true })
    const client = newClient()
    const tree = () => (
      <QueryClientProvider client={client}>
        <WelcomeGuide fromInstall={fromInstall} pollMs={POLL_MS} />
      </QueryClientProvider>
    )
    const { rerender } = render(tree())
    const before = await screen.findByRole('region', { name: 'Sample article' })
    await act(async () => setMarks({ learning: true, lookedUp: true }))
    let resolveHistory: (value: unknown) => void = () => {}
    mockOverview.mockReturnValue(
      new Promise((resolve) => {
        resolveHistory = resolve
      })
    )
    signedIn()
    await act(async () => rerender(tree()))
    expect(screen.getByRole('region', { name: 'Sample article' })).toBe(before)
    await act(async () => resolveHistory(overview(1)))
    await screen.findByRole('heading', { name: "You're all set" })
    expect(screen.getByRole('region', { name: 'Sample article' })).toBe(before)
  }
)
