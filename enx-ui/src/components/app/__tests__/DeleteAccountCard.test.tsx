import SettingsLayout from '@/app/(default)/(app)/settings/layout'
import { withServerEnv } from '@/test/serverEnv'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DeleteAccountCard from '../DeleteAccountCard'
import { apiService } from '@/services/api'
import { IntlWrapper } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'

jest.mock('@/services/api', () => ({
  apiService: { getMe: jest.fn(), deleteMyAccount: jest.fn() },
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
  it('renders the deletion card in the chosen language inside the English app', async () => {
    setRuntimeEnv({ EDITION: 'cn' })
    renderCard('en', await SettingsLayout({ children: <DeleteAccountCard /> }))
    expect(screen.getByText(/同一微信/)).toBeInTheDocument()
  })
})
