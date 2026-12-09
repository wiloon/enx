import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import BetaJoin from '../BetaJoin'
import { IntlWrapper } from '@/test-utils/intl'
import { useMe } from '@/hooks/useMe'
import { apiService } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import type { UiLanguage } from '@/lib/uiLanguage'
import en from '../../../../messages/en.json'
import zh from '../../../../messages/zh.json'

jest.mock('@/services/api', () => ({
  apiService: {
    getBetaInvite: jest.fn(),
    claimBetaInvite: jest.fn(),
    getMe: jest.fn(),
    isAccountDisabled: jest.fn(),
  },
}))
jest.mock('@/hooks/useAuth', () => ({ useAuth: jest.fn() }))

const api = apiService as jest.Mocked<typeof apiService>
const auth = useAuth as jest.Mock

const ME = {
  id: 'u1',
  name: 'A',
  email: 'a@example.com',
  status: 'active',
  isAdmin: false,
  avatarUrl: '',
  createdAt: '2026-01-01T00:00:00Z',
}

function renderJoin(language: UiLanguage = 'en', client = newClient()) {
  const Wrapper = IntlWrapper(language)
  return render(
    <QueryClientProvider client={client}>
      <Wrapper>
        <BetaJoin token="abc" />
        <MeProbe />
      </Wrapper>
    </QueryClientProvider>
  )
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

// Stands for the account pages that share the ['me'] query.
function MeProbe() {
  const { me } = useMe()
  return (
    <p data-testid="me">{me ? me.betaPrograms.join(',') || 'none' : '-'}</p>
  )
}

const claimable = {
  success: true,
  data: { state: 'claimable', programName: 'Spring beta', credits: 500 },
}

beforeEach(() => {
  jest.resetAllMocks()
  auth.mockReturnValue({ isAuthenticated: true, isLoading: false })
  api.isAccountDisabled.mockReturnValue(false)
  api.getMe.mockResolvedValue({
    success: true,
    data: { ...ME, betaPrograms: [] },
  })
  api.getBetaInvite.mockResolvedValue(claimable)
})

describe('signed out', () => {
  it('waits for Clerk without fetching or showing links', () => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: true })
    renderJoin()

    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
    expect(api.getBetaInvite).not.toHaveBeenCalled()
  })

  it('offers sign-in and sign-up back to the exact invite, with no request', () => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: false })
    renderJoin()

    const back = encodeURIComponent('/join/abc')
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      `/sign-in?redirect_url=${back}`
    )
    expect(
      screen.getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', `/sign-up?redirect_url=${back}`)
    expect(api.getBetaInvite).not.toHaveBeenCalled()
    expect(screen.queryByText('Spring beta')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
  })
})

describe('claimable invite', () => {
  afterEach(() => setRuntimeEnv({}))

  // The info link resolves through hrefInUiLanguage: the deployment default
  // language is unprefixed, the other one has a prefix (ADR-106 Decision 4).
  it.each([
    ['en', en.BetaJoin, 'en', '/beta', 500],
    ['zh', zh.BetaJoin, 'en', '/zh/beta', 250],
    ['en', en.BetaJoin, 'zh', '/en/beta', 80],
    ['zh', zh.BetaJoin, 'zh', '/beta', 1234],
  ] as const)(
    'shows the program, reward and info link in %s on a %s-default deployment',
    async (language, copy, defaultLanguage, info, credits) => {
      setRuntimeEnv({ UI_DEFAULT_LANGUAGE: defaultLanguage })
      api.getBetaInvite.mockResolvedValue({
        ...claimable,
        data: { ...claimable.data, credits },
      })
      renderJoin(language)

      expect(await screen.findByText('Spring beta')).toBeInTheDocument()
      expect(
        screen.getByText(
          language === 'en'
            ? `${credits.toLocaleString('en-US')} credits, which never expire`
            : `${credits.toLocaleString('en-US')} 积分，永不过期`
        )
      ).toBeInTheDocument()
      expect(screen.getByRole('link', { name: copy.info })).toHaveAttribute(
        'href',
        info
      )
      expect(screen.getByRole('button', { name: copy.join })).toBeEnabled()
      expect(api.getBetaInvite).toHaveBeenCalledWith('abc')
    }
  )

  it('disables Join while pending, then shows the credits, links to /account and reloads ["me"]', async () => {
    let finish!: (v: unknown) => void
    api.claimBetaInvite.mockReturnValue(
      new Promise((resolve) => (finish = resolve)) as never
    )
    renderJoin()
    expect(
      await screen.findByText('none', { selector: '[data-testid=me]' })
    ).toBeInTheDocument()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )
    expect(
      await screen.findByRole('button', { name: 'Joining…' })
    ).toBeDisabled()
    expect(api.claimBetaInvite).toHaveBeenCalledTimes(1)
    expect(api.claimBetaInvite).toHaveBeenCalledWith('abc')

    api.getMe.mockResolvedValue({
      success: true,
      data: { ...ME, betaPrograms: ['Spring beta'] },
    })
    await act(async () => {
      finish({
        success: true,
        data: { creditsGranted: 1200, membership: {} },
      })
    })

    expect(
      await screen.findByText('1,200 credits were added to your account.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to your account' })
    ).toHaveAttribute('href', '/account')
    expect(screen.queryByRole('button', { name: /join/i })).toBeNull()
    expect(
      await screen.findByText('Spring beta', { selector: '[data-testid=me]' })
    ).toBeInTheDocument()
  })
})

describe('refusals', () => {
  it.each([
    'not_found',
    'revoked',
    'expired',
    'full',
    'program_ended',
    'wrong_email',
    'already_member',
    'already_claimed',
    'unavailable',
  ] as const)(
    'shows the localised GET state %s without a Join button',
    async (state) => {
      api.getBetaInvite.mockResolvedValue({ success: true, data: { state } })
      renderJoin()

      expect(
        await screen.findByText(en.BetaJoin.notice[state])
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
    }
  )

  it.each([
    ['account_disabled', { status: 403, code: 'account_disabled' }],
    ['email_required', { status: 403, code: 'email_required' }],
    ['sign_in_again', { status: 401, code: 'user_not_found' }],
    ['deletion_in_progress', { status: 503, code: 'deletion_in_progress' }],
  ] as const)(
    'shows the %s guidance for a failed GET without a Join button',
    async (key, resp) => {
      api.getBetaInvite.mockResolvedValue({ success: false, ...resp })
      renderJoin()

      expect(
        await screen.findByText(en.BetaJoin.notice[key])
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
    }
  )

  it('shows the Chinese reason for a GET refusal', async () => {
    api.getBetaInvite.mockResolvedValue({
      success: true,
      data: { state: 'expired' },
    })
    renderJoin('zh')

    expect(
      await screen.findByText(zh.BetaJoin.notice.expired)
    ).toBeInTheDocument()
  })

  it('replaces the claimable view with the refusal a POST returns', async () => {
    api.claimBetaInvite.mockResolvedValue({
      success: false,
      status: 409,
      code: 'full',
      error: 'This invite link has no places left.',
    })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(
      await screen.findByText('This invite link has no places left.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
    expect(screen.queryByText('Spring beta')).toBeNull()
  })

  it('shows the unavailable copy for a 503 POST code', async () => {
    api.claimBetaInvite.mockResolvedValue({
      success: false,
      status: 503,
      code: 'unavailable',
    })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(
      await screen.findByText('Beta sign-up is not available right now.')
    ).toBeInTheDocument()
  })

  it('links to /account for already_member', async () => {
    api.getBetaInvite.mockResolvedValue({
      success: true,
      data: {
        state: 'already_member',
        programName: 'Spring beta',
        credits: 500,
      },
    })
    renderJoin()

    expect(
      await screen.findByText("You're already in this beta.")
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to your account' })
    ).toHaveAttribute('href', '/account')
  })

  it('never shows the invited email on a wrong-email refusal', async () => {
    api.claimBetaInvite.mockResolvedValue({
      success: false,
      status: 409,
      code: 'wrong_email',
      error: 'This invite is for secret@example.com',
    })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(
      await screen.findByText(en.BetaJoin.notice.wrong_email)
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('secret@example.com')
  })
})

describe('failures', () => {
  it('shows the disabled notice at once when the client is already latched', async () => {
    api.isAccountDisabled.mockReturnValue(true)
    api.getBetaInvite.mockResolvedValue({
      success: false,
      error: 'This account has been disabled.',
    })
    renderJoin()

    expect(
      await screen.findByText(en.BetaJoin.notice.account_disabled)
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
  })

  it('offers a user-initiated GET retry after a failed preview', async () => {
    api.getBetaInvite.mockResolvedValueOnce({ success: false, status: 502 })
    renderJoin()

    expect(
      await screen.findByText(en.BetaJoin.notice.retry)
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
    expect(api.getBetaInvite).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Spring beta')).toBeInTheDocument()
    expect(api.getBetaInvite).toHaveBeenCalledTimes(2)
  })

  it('keeps Join enabled for a manual retry after a failed POST', async () => {
    api.claimBetaInvite
      .mockResolvedValueOnce({
        success: false,
        error: "Can't reach Catglish right now.",
      })
      .mockResolvedValueOnce({
        success: true,
        data: { creditsGranted: 500, membership: {} } as never,
      })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(
      await screen.findByText(en.BetaJoin.notice.retry)
    ).toBeInTheDocument()
    const join = screen.getByRole('button', { name: 'Join the beta' })
    expect(join).toBeEnabled()
    expect(api.claimBetaInvite).toHaveBeenCalledTimes(1)

    fireEvent.click(join)

    expect(
      await screen.findByText('500 credits were added to your account.')
    ).toBeInTheDocument()
    expect(api.claimBetaInvite).toHaveBeenCalledTimes(2)
  })

  it('keeps Join enabled while the account is being deleted', async () => {
    api.claimBetaInvite.mockResolvedValue({
      success: false,
      status: 503,
      code: 'deletion_in_progress',
    })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(
      await screen.findByText(en.BetaJoin.notice.deletion_in_progress)
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Join the beta' })).toBeEnabled()
  })

  it('treats an unrecognised state as a failure to retry', async () => {
    api.getBetaInvite.mockResolvedValue({
      success: true,
      data: { state: 'brand_new' },
    })
    renderJoin()

    expect(
      await screen.findByText(en.BetaJoin.notice.retry)
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument()
  })
})
