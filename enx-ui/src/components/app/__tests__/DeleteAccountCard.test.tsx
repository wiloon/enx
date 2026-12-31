import '@/test-utils/catalogLabels'
import SettingsLayout from '@/app/(default)/(app)/settings/layout'
import SettingsPage from '@/app/(default)/(app)/settings/page'
import { withServerEnv } from '@/test/serverEnv'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DeleteAccountCard from '../DeleteAccountCard'
import { apiService } from '@/services/api'
import { IntlWrapper } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'

jest.mock('@/services/api', () => ({
  apiService: {
    getMe: jest.fn(),
    getPreferences: jest.fn(),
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
  useAuth: () => ({ logout: mockLogout }),
}))

function renderCard(
  language: 'en' | 'zh' = 'en',
  card: React.ReactNode = <DeleteAccountCard />
) {
  ;(apiService.getMe as jest.Mock).mockResolvedValue({
    success: true,
    data: { email: 'a@example.com' },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      {card}
    </QueryClientProvider>,
    { wrapper: IntlWrapper(language) }
  )
}

// The refund policy stays English whatever the default UI language is.
describe('DeleteAccountCard refund link', () => {
  it('points at /refund when the default language is English', () => {
    setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'en' })
    renderCard()
    expect(screen.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/refund'
    )
  })

  it('points at /en/refund when the default language is Chinese', () => {
    setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' })
    renderCard()
    expect(screen.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/en/refund'
    )
  })
})

afterEach(() => {
  setRuntimeEnv({})
  jest.clearAllMocks()
})

it.each([
  ['cn', 'en', /same WeChat account/],
  ['cn', 'zh', /同一微信/],
  ['global', 'en', /same email/],
] as const)(
  'shows deletion identity for %s in %s',
  (edition, language, warning) => {
    setRuntimeEnv({ EDITION: edition })
    renderCard(language)
    expect(screen.getByText(warning)).toBeInTheDocument()
  }
)

describe('China settings language', () => {
  withServerEnv({
    EDITION: 'cn',
    AUTH_PROVIDER: 'logto',
    UI_LANGUAGES: 'en,zh',
  })
  it('keeps the English Settings heading and shows the Chinese deletion card', async () => {
    setRuntimeEnv({ EDITION: 'cn' })
    ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
      success: true,
      data: {
        aiWordFallback: { value: null, effective: true, editable: true },
      },
    })
    renderCard('en', await SettingsLayout({ children: <SettingsPage /> }))

    expect(screen.getByText('注销账号')).toBeVisible()
    expect(screen.getByText(/同一微信/)).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'Account Preferences' })
    ).toBeInTheDocument()
    expect(await screen.findByRole('switch')).toBeVisible()
  })
})
