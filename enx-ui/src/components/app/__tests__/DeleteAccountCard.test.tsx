import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DeleteAccountCard from '../DeleteAccountCard'
import { apiService } from '@/services/api'
import { setRuntimeEnv } from '@/test/runtimeEnv'

jest.mock('@/services/api', () => ({
  apiService: { getMe: jest.fn(), deleteMyAccount: jest.fn() },
}))
jest.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ logout: jest.fn() }),
}))

function renderCard() {
  ;(apiService.getMe as jest.Mock).mockResolvedValue({
    success: true,
    data: { email: 'a@example.com' },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DeleteAccountCard />
    </QueryClientProvider>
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
