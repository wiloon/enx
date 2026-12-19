import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DeleteAccountCard from '../DeleteAccountCard'
import { apiService } from '@/services/api'
import { IntlWrapper } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'

jest.mock('@/services/api', () => ({
  apiService: { getMe: jest.fn(), deleteMyAccount: jest.fn() },
}))
const mockLogout = jest.fn()
jest.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ logout: mockLogout }),
}))

function renderCard(language: 'en' | 'zh' = 'en') {
  ;(apiService.getMe as jest.Mock).mockResolvedValue({
    success: true,
    data: { email: 'a@example.com' },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DeleteAccountCard />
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
  ['en', /same WeChat account/],
  ['zh', /同一微信/],
] as const)('shows China deletion identity in %s', (language, warning) => {
  setRuntimeEnv({ EDITION: 'cn' })
  renderCard(language)
  expect(screen.getByText(warning)).toBeInTheDocument()
})

it('requires exact confirmation and logs out only after successful deletion', async () => {
  const remove = apiService.deleteMyAccount as jest.Mock
  remove
    .mockResolvedValueOnce({
      success: false,
      error: 'Account deletion is unavailable',
    })
    .mockResolvedValueOnce({ success: true })
  renderCard()
  const input = screen.getByRole('textbox')
  const button = screen.getByRole('button', { name: 'Delete my account' })
  for (const value of ['delete', '\u00a0DELETE', 'DELETE\uFEFF']) {
    fireEvent.change(input, { target: { value } })
    expect(button).toBeDisabled()
  }
  fireEvent.change(input, { target: { value: ' \tDELETE ' } })
  expect(button).toBeEnabled()
  fireEvent.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Account deletion is unavailable'
  )
  expect(remove).toHaveBeenCalledWith(' \tDELETE ')
  expect(mockLogout).not.toHaveBeenCalled()
  fireEvent.click(button)
  await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1))
})
