import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import BetaJoin from '../BetaJoin'
import { IntlWrapper } from '@/test-utils/intl'
import { useMe } from '@/hooks/useMe'
import { apiService } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import type { UiLanguage } from '@/lib/uiLanguage'
import { LEGAL } from '@/lib/legal'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import en from '../../../../messages/en.json'
import zh from '../../../../messages/zh.json'

jest.mock('@/services/api', () => ({
  apiService: {
    getBetaInvite: jest.fn(),
    getBetaInvitePreview: jest.fn(),
    claimBetaInvite: jest.fn(),
    getMe: jest.fn(),
    isAccountDisabled: jest.fn(),
  },
}))
jest.mock('@/hooks/useAuth', () => ({ useAuth: jest.fn() }))
// useMe keys its query by the session subject: a signed-in test account when
// the mocked useAuth says so.
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({
    subject: jest.requireMock('@/hooks/useAuth').useAuth().isAuthenticated
      ? 'u1'
      : null,
  }),
}))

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
  const invite = () => (
    <QueryClientProvider client={client}>
      <Wrapper>
        <BetaJoin token="abc" />
        <MeProbe />
      </Wrapper>
    </QueryClientProvider>
  )
  const view = render(invite())
  return () => view.rerender(invite())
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
  data: {
    state: 'claimable',
    programName: 'Spring beta',
    credits: 500,
    joinCreditsExpiry: { kind: 'never' as const },
  },
}

function expectActionLayout() {
  expect(screen.getByRole('separator')).toBeInTheDocument()
  expect(
    screen.getByRole('main').querySelector('[data-slot="card"]')
  ).toBeNull()
}

async function expectConfirmation(
  heading: string,
  program: string,
  amount: string
) {
  const main = screen.getByRole('main')
  const success = await within(main).findByRole('heading', {
    name: heading,
    level: 1,
  })
  expect(within(main).getAllByRole('heading')).toEqual([success])
  expect(within(main).getByText(program)).toBeInTheDocument()
  expect(
    within(main).getByText(amount, { selector: 'strong' })
  ).toBeInTheDocument()
  expect(main.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  expect(within(main).queryByRole('separator')).toBeNull()
  return main
}

function expectPendingInvite() {
  const copy = en.BetaJoin
  expect(screen.getByRole('heading', { name: copy.title })).toBeInTheDocument()
  expect(screen.getByText(copy.intro)).toBeInTheDocument()
  expect(
    screen.getByRole('heading', { name: copy.benefitsHeading })
  ).toBeInTheDocument()
  for (const benefit of [copy.benefitFeatures, copy.supportingBenefits]) {
    expect(screen.getByText(benefit)).toBeInTheDocument()
  }
  expect(
    screen.getByRole('link', { name: `${copy.info} ${en.Link.opensInNewTab}` })
  ).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(
    'Checking your invitation…'
  )
  expectActionLayout()
  expect(screen.queryByText('Spring beta')).toBeNull()
  expect(screen.queryByText(/credits that pay for the AI features/i)).toBeNull()
  expect(screen.queryByRole('link', { name: copy.signIn })).toBeNull()
  expect(screen.queryByRole('link', { name: copy.signUp })).toBeNull()
  expect(screen.queryByRole('button', { name: copy.join })).toBeNull()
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

describe.each([
  ['signed out', false],
  ['signed in', true],
] as const)('%s with a claimable invitation', (_session, isAuthenticated) => {
  it.each([
    [
      'en',
      en.BetaJoin,
      'Catglish is a Chrome extension that helps you read English on the web. Click a word to look it up, or select a sentence to see its translation in the browser’s side panel.',
      'AI explanations and translations are currently available in English and Simplified Chinese.',
    ],
    [
      'zh',
      zh.BetaJoin,
      'Catglish 是一款帮助你在网页上阅读英文的 Chrome 扩展。点击单词即可查词，选中句子就能在浏览器侧边栏查看译文。',
      'AI 释义和翻译目前支持英文和简体中文。',
    ],
  ] as const)(
    'introduces Catglish and its AI languages before the beta benefits in %s',
    async (language, copy, intro, languageNote) => {
      auth.mockReturnValue({ isAuthenticated, isLoading: false })
      api.getBetaInvitePreview.mockResolvedValue(claimable)
      renderJoin(language)

      const program = await screen.findByText(claimable.data.programName)
      const title = screen.getByRole('heading', { level: 1, name: copy.title })
      const introduction = screen.getByText(intro)
      const note = screen.getByText(languageNote)
      const benefits = screen.getByRole('heading', {
        name: copy.benefitsHeading,
      })

      expect(title.compareDocumentPosition(program)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
      expect(program.compareDocumentPosition(introduction)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
      expect(introduction.compareDocumentPosition(note)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
      expect(note.compareDocumentPosition(benefits)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    }
  )
})

describe('signed out', () => {
  beforeEach(() => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: false })
    api.getBetaInvitePreview.mockResolvedValue(claimable)
  })

  it('waits for Clerk without fetching or showing links', () => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: true })
    renderJoin()

    expectPendingInvite()
    expect(api.getBetaInvitePreview).not.toHaveBeenCalled()
    expect(api.getBetaInvite).not.toHaveBeenCalled()
  })

  it('shows the invite, the product, the benefits and auth links back to the exact invite', async () => {
    renderJoin()
    expectPendingInvite()

    expect(await screen.findByText('Spring beta')).toBeInTheDocument()
    expect(
      screen.getByText(
        '500 credits that never expire and pay for the AI features'
      )
    ).toBeInTheDocument()
    const back = encodeURIComponent('/join/abc')
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      `/sign-in?redirect_url=${back}`
    )
    expect(
      screen.getByRole('link', { name: 'Create account' })
    ).toHaveAttribute('href', `/sign-up?redirect_url=${back}`)
    expect(screen.getByText('Already have an account?')).toContainElement(
      screen.getByRole('link', { name: 'Sign in' })
    )
    expectActionLayout()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
    expect(api.getBetaInvitePreview).toHaveBeenCalledWith('abc')
    expect(api.getBetaInvite).not.toHaveBeenCalled()
  })

  it('uses the same action layout when a visitor becomes signed in', async () => {
    const refresh = renderJoin()
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeVisible()
    const separator = screen.getByRole('separator')
    auth.mockReturnValue({ isAuthenticated: true, isLoading: false })
    refresh()
    expect(
      await screen.findByRole('button', { name: 'Join the beta' })
    ).toBeEnabled()
    expectActionLayout()
    expect(screen.getByRole('separator')).toBe(separator)
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
    expect(api.getBetaInvite).toHaveBeenCalledWith('abc')
    expect(api.claimBetaInvite).not.toHaveBeenCalled()
  })

  it.each([
    'not_found',
    'revoked',
    'expired',
    'full',
    'program_ended',
    'unavailable',
  ] as const)(
    'shows the %s refusal, the product and no auth links',
    async (state) => {
      api.getBetaInvitePreview.mockResolvedValue({
        success: true,
        data: { state },
      })
      renderJoin()
      expectPendingInvite()

      expect(
        await screen.findByText(en.BetaJoin.notice[state])
      ).toBeInTheDocument()
      expectActionLayout()
      expect(screen.getByText(en.BetaJoin.intro)).toBeInTheDocument()
      expect(
        screen.getByRole('link', {
          name: `${en.BetaJoin.info} ${en.Link.opensInNewTab}`,
        })
      ).toBeVisible()
      expect(
        screen.getByText('Credits that pay for the AI features')
      ).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Create account' })).toBeNull()
    }
  )

  it('shows retry for a failed preview, with no auth links, and Try again refetches it', async () => {
    api.getBetaInvitePreview.mockResolvedValueOnce({
      success: false,
      status: 502,
    })
    renderJoin()
    expectPendingInvite()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.BetaJoin.notice.retry
    )
    expectActionLayout()
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Create account' })).toBeNull()
    expect(api.getBetaInvitePreview).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Spring beta')).toBeInTheDocument()
    expect(api.getBetaInvitePreview).toHaveBeenCalledTimes(2)
  })
})

describe('credit expiry wording', () => {
  beforeEach(() => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: false })
  })

  it.each([
    [
      'en',
      { kind: 'days', days: 30 },
      '500 credits, valid for 30 days after you join, that pay for the AI features',
    ],
    [
      'en',
      { kind: 'days', days: 1 },
      '500 credits, valid for 1 day after you join, that pay for the AI features',
    ],
    [
      'en',
      { kind: 'never' },
      '500 credits that never expire and pay for the AI features',
    ],
    ['en', undefined, '500 credits that pay for the AI features'],
    [
      'zh',
      { kind: 'days', days: 30 },
      '500 积分，加入后 30 天内有效，可用于 AI 功能',
    ],
    ['zh', { kind: 'never' }, '500 积分，永不过期，可用于 AI 功能'],
    ['zh', undefined, '500 积分，可用于 AI 功能'],
  ] as const)('%s, %j', async (language, joinCreditsExpiry, text) => {
    api.getBetaInvitePreview.mockResolvedValue({
      success: true,
      data: { ...claimable.data, joinCreditsExpiry },
    } as never)
    renderJoin(language)

    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})

describe('claimable invite', () => {
  it('shows the static invitation while the signed-in preview loads', async () => {
    renderJoin()
    expectPendingInvite()
    expect(
      await screen.findByRole('button', { name: 'Join the beta' })
    ).toBeEnabled()
    expectActionLayout()
    expect(screen.queryByRole('status')).toBeNull()
    expect(api.claimBetaInvite).not.toHaveBeenCalled()
  })

  afterEach(() => setRuntimeEnv({}))

  it.each([
    ['en', 'en', '/beta', '/', 500],
    ['zh', 'en', '/zh/beta', '/zh', 250],
    ['en', 'zh', '/en/beta', '/en', 80],
    ['zh', 'zh', '/beta', '/', 1234],
  ] as const)(
    'shows the reward and localized new-tab links in %s on a %s-default deployment',
    async (language, defaultLanguage, info, homepage, credits) => {
      const copy = (language === 'en' ? en : zh).BetaJoin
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
            ? `${credits.toLocaleString('en-US')} credits that never expire and pay for the AI features`
            : `${credits.toLocaleString('en-US')} 积分，永不过期，可用于 AI 功能`
        )
      ).toBeInTheDocument()
      const cue =
        language === 'en' ? '(opens in a new tab)' : '（在新标签页打开）'
      for (const [label, href] of [
        [copy.info, info],
        [copy.learnMore, homepage],
      ]) {
        const link = screen.getByRole('link', { name: `${label} ${cue}` })
        expect(within(link).getByText(cue)).toHaveClass('sr-only')
        expect(link).toHaveAttribute('href', href)
        expect(link).toHaveAttribute('target', '_blank')
      }
      expect(screen.getByRole('button', { name: copy.join })).toBeEnabled()
      expect(
        await screen.findByText(
          language === 'en'
            ? 'Signed in as a@example.com'
            : '已登录：a@example.com'
        )
      ).toBeInTheDocument()
      expect(api.getBetaInvite).toHaveBeenCalledWith('abc')
      expect(api.getBetaInvitePreview).not.toHaveBeenCalled()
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
    expectActionLayout()
    expect(api.claimBetaInvite).toHaveBeenCalledTimes(1)
    expect(api.claimBetaInvite).toHaveBeenCalledWith('abc')

    api.getMe.mockResolvedValue({
      success: true,
      data: { ...ME, betaPrograms: ['Spring beta'] },
    })
    await act(async () => {
      finish({
        success: true,
        data: {
          creditsGranted: 1200,
          creditsExpireAt: new Date(2027, 0, 28, 12).getTime() / 1000,
          membership: {
            id: 'm1',
            programName: 'Autumn cohort',
            creditsGranted: 1,
            startedAt: 0,
          },
        },
      })
    })

    const main = await expectConfirmation(
      'You’ve joined the Catglish beta',
      'Beta program · Autumn cohort',
      '1,200'
    )
    expect(main).toHaveTextContent('1,200 credits were added to your account.')
    expect(within(main).getByText('Expires January 28, 2027')).toBeVisible()
    expect(main).not.toHaveTextContent('Spring beta')
    expect(screen.getByRole('link', { name: 'View account' })).toHaveAttribute(
      'href',
      '/account'
    )
    expect(
      screen.getByRole('link', { name: 'Set up Catglish' })
    ).toHaveAttribute('href', '/welcome')
    expect(screen.queryByRole('button', { name: /join/i })).toBeNull()
    expect(
      await screen.findByText('Spring beta', { selector: '[data-testid=me]' })
    ).toBeInTheDocument()
  })

  it('shows the same success hierarchy with the claimed program in Chinese', async () => {
    api.claimBetaInvite.mockResolvedValue({
      success: true,
      data: {
        creditsGranted: 80,
        creditsExpireAt: new Date(2027, 0, 28, 12).getTime() / 1000,
        membership: {
          id: 'm1',
          programName: 'Autumn cohort',
          creditsGranted: 3,
          startedAt: 0,
        },
      },
    })
    renderJoin('zh')

    fireEvent.click(await screen.findByRole('button', { name: '加入内测' }))

    const main = await expectConfirmation(
      '你已加入 Catglish 内测',
      '内测计划 · Autumn cohort',
      '80'
    )
    expect(main).toHaveTextContent('已向你的账号添加 80 点额度。')
    expect(within(main).getByText('2027年1月28日到期')).toBeVisible()
    expect(main).not.toHaveTextContent('Spring beta')
    expect(
      screen.getByRole('link', { name: '开始设置 Catglish' })
    ).toHaveAttribute('href', '/welcome')
    expect(screen.getByRole('link', { name: '查看账号' })).toHaveAttribute(
      'href',
      '/account'
    )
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
      expectActionLayout()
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
      expectActionLayout()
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

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This invite link has no places left.'
    )
    expectActionLayout()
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
    expectActionLayout()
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
    expectActionLayout()
    expect(
      screen.getByRole('link', { name: 'Go to your account' })
    ).toHaveAttribute('href', '/account')
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull()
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
    expectActionLayout()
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
    expectActionLayout()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
  })

  it('offers a user-initiated GET retry after a failed preview', async () => {
    api.getBetaInvite.mockResolvedValueOnce({ success: false, status: 502 })
    renderJoin()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.BetaJoin.notice.retry
    )
    expectActionLayout()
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
        data: {
          creditsGranted: 500,
          membership: {
            id: 'm1',
            programName: 'Autumn cohort',
            creditsGranted: 9,
            startedAt: 0,
          },
        },
      })
    renderJoin()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Join the beta' })
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.BetaJoin.notice.retry
    )
    expectActionLayout()
    const join = screen.getByRole('button', { name: 'Join the beta' })
    expect(join).toBeEnabled()
    expect(api.claimBetaInvite).toHaveBeenCalledTimes(1)

    fireEvent.click(join)

    const main = screen.getByRole('main')
    expect(
      await within(main).findByText('Beta program · Autumn cohort')
    ).toBeInTheDocument()
    expect(main).toHaveTextContent('500 credits were added to your account.')
    expect(within(main).queryByText(/^Expires /)).not.toBeInTheDocument()
    expect(main).not.toHaveTextContent('Spring beta')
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
    expectActionLayout()
    expect(screen.getByRole('button', { name: 'Join the beta' })).toBeEnabled()
  })

  it('treats an unrecognised state as a failure to retry', async () => {
    api.getBetaInvite.mockResolvedValue({
      success: true,
      data: { state: 'brand_new' },
    })
    renderJoin()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.BetaJoin.notice.retry
    )
    expectActionLayout()
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument()
  })
})

const REMOVED_COPY = {
  en: {
    notice: 'Your membership in this beta has ended.',
    support: 'Contact support',
    join: 'Join the beta',
    already: 'You have already joined this beta.',
  },
  zh: {
    notice: '你在本次内测的成员资格已结束。',
    support: '联系客服',
    join: '加入内测',
    already: '你已经加入过本次内测。',
  },
} as const

const removedPreview = {
  success: true,
  data: {
    state: 'already_claimed',
    membershipEndReason: 'removed',
    programName: 'Spring beta',
    credits: 500,
  },
}

const removedClaim = {
  success: false,
  status: 409,
  code: 'already_claimed',
  membershipEndReason: 'removed',
  error: 'You have already joined this beta.',
}

describe('removed membership', () => {
  beforeEach(() => setRuntimeEnv({}))
  afterEach(() => setRuntimeEnv({}))

  it.each([
    ['en', 'preview'],
    ['zh', 'preview'],
    ['en', 'claim'],
    ['zh', 'claim'],
  ] as const)(
    'shows the %s membership-ended notice and support link for a removed %s',
    async (language, path) => {
      const copy = REMOVED_COPY[language]
      if (path === 'preview') {
        api.getBetaInvite.mockResolvedValue(removedPreview)
      } else {
        api.claimBetaInvite.mockResolvedValue(removedClaim)
      }
      renderJoin(language)
      if (path === 'claim') {
        fireEvent.click(await screen.findByRole('button', { name: copy.join }))
      }

      expect(await screen.findByRole('alert')).toHaveTextContent(copy.notice)
      expect(screen.queryByText(copy.already)).toBeNull()
      expect(screen.getByRole('link', { name: copy.support })).toHaveAttribute(
        'href',
        `mailto:${LEGAL.contactEmail}`
      )
      expect(screen.queryByRole('button', { name: copy.join })).toBeNull()
      expectActionLayout()
    }
  )

  it.each([
    ['en', '500 credits that never expire and pay for the AI features'],
    ['zh', '500 积分，永不过期，可用于 AI 功能'],
  ] as const)(
    'keeps the preview name and credit amount when a removed %s claim replaces Join',
    async (language, credits) => {
      api.claimBetaInvite.mockResolvedValue(removedClaim)
      renderJoin(language)

      expect(await screen.findByText('Spring beta')).toBeInTheDocument()
      expect(screen.getByText(credits)).toBeInTheDocument()

      fireEvent.click(
        screen.getByRole('button', { name: REMOVED_COPY[language].join })
      )

      expect(await screen.findByRole('alert')).toHaveTextContent(
        REMOVED_COPY[language].notice
      )
      expect(screen.getByText('Spring beta')).toBeInTheDocument()
      expect(screen.getByText(credits)).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: REMOVED_COPY[language].join })
      ).toBeNull()
    }
  )

  it('addresses support at the China edition mailbox', async () => {
    setRuntimeEnv({ EDITION: 'cn' })
    api.getBetaInvite.mockResolvedValue(removedPreview)
    renderJoin()

    expect(
      await screen.findByRole('link', { name: REMOVED_COPY.en.support })
    ).toHaveAttribute('href', `mailto:${CN_EDITION_PROFILE.contactEmail}`)
  })
})

describe('preserved invite notices', () => {
  it.each([
    ['preview', undefined],
    ['preview', 'program_ended'],
    ['preview', 'REMOVED'],
    ['preview', ''],
    ['claim', undefined],
    ['claim', 'program_ended'],
    ['claim', 'REMOVED'],
    ['claim', ''],
  ] as const)(
    'keeps the generic already-joined copy for a %s when the end reason is %p',
    async (path, reason) => {
      const reasonField =
        reason === undefined ? {} : { membershipEndReason: reason }
      if (path === 'preview') {
        api.getBetaInvite.mockResolvedValue({
          success: true,
          data: { state: 'already_claimed', ...reasonField },
        })
      } else {
        api.claimBetaInvite.mockResolvedValue({
          success: false,
          status: 409,
          code: 'already_claimed',
          error: 'You have already joined this beta.',
          ...reasonField,
        })
      }
      renderJoin()
      if (path === 'claim') {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Join the beta' })
        )
      }

      expect(await screen.findByRole('alert')).toHaveTextContent(
        en.BetaJoin.notice.already_claimed
      )
      expect(screen.queryByText(en.BetaJoin.notice.membership_ended)).toBeNull()
      expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull()
    }
  )

  it('keeps the program-ended copy when a removed reason arrives with it', async () => {
    api.getBetaInvite.mockResolvedValue({
      success: true,
      data: { state: 'program_ended', membershipEndReason: 'removed' },
    })
    renderJoin()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      en.BetaJoin.notice.program_ended
    )
    expect(screen.queryByText(en.BetaJoin.notice.membership_ended)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Join the beta' })).toBeNull()
  })

  it('keeps a public claimable preview free of the removal notice', async () => {
    auth.mockReturnValue({ isAuthenticated: false, isLoading: false })
    api.getBetaInvitePreview.mockResolvedValue(claimable)
    renderJoin()

    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeVisible()
    expect(screen.getByText('Spring beta')).toBeInTheDocument()
    expect(screen.queryByText(en.BetaJoin.notice.membership_ended)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull()
    expect(api.getBetaInvite).not.toHaveBeenCalled()
  })
})
