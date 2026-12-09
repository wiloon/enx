import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import BetaCredits from '../BetaCredits'
import { IntlWrapper } from '@/test-utils/intl'
import { apiService } from '@/services/api'
import type { UiLanguage } from '@/lib/uiLanguage'

jest.mock('@/services/api', () => ({
  apiService: { getBetaInvitePreview: jest.fn() },
}))

const api = apiService as jest.Mocked<typeof apiService>

const AMOUNT = /^300 free credits, added to your account/
const NO_AMOUNT =
  /^Free credits, added to your account.*Your invite shows how many/

function renderCredits(token?: string, language: UiLanguage = 'en') {
  const Wrapper = IntlWrapper(language)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <Wrapper>
        <BetaCredits token={token} />
      </Wrapper>
    </QueryClientProvider>
  )
}

// Lets the stubbed request resolve and the query settle.
const settle = () => act(async () => {})

beforeEach(() => jest.resetAllMocks())

it('without a token shows the no-amount sentence and makes no request', () => {
  renderCredits()

  expect(screen.getByText(NO_AMOUNT)).toBeInTheDocument()
  expect(api.getBetaInvitePreview).not.toHaveBeenCalled()
})

it('shows the amount for a claimable invite', async () => {
  api.getBetaInvitePreview.mockResolvedValue({
    success: true,
    data: { state: 'claimable', programName: 'Spring', credits: 300 },
  })
  renderCredits('abc')

  expect(await screen.findByText(AMOUNT)).toBeInTheDocument()
  expect(api.getBetaInvitePreview).toHaveBeenCalledWith('abc')
})

it('formats a large amount with a thousands separator', async () => {
  api.getBetaInvitePreview.mockResolvedValue({
    success: true,
    data: { state: 'claimable', credits: 1200 },
  })
  renderCredits('abc')

  expect(await screen.findByText(/^1,200 free credits/)).toBeInTheDocument()
})

it('shows the amount in Chinese', async () => {
  api.getBetaInvitePreview.mockResolvedValue({
    success: true,
    data: { state: 'claimable', credits: 300 },
  })
  renderCredits('abc', 'zh')

  expect(await screen.findByText(/^300 免费积分/)).toBeInTheDocument()
})

it.each([
  ['not_found', { state: 'not_found' }],
  ['expired', { state: 'expired', credits: 300 }],
  ['full', { state: 'full', credits: 300 }],
])('shows no amount when the invite is %s', async (_name, data) => {
  api.getBetaInvitePreview.mockResolvedValue({ success: true, data })
  renderCredits('abc')

  await settle()
  expect(screen.queryByText(AMOUNT)).not.toBeInTheDocument()
  expect(screen.getByText(NO_AMOUNT)).toBeInTheDocument()
})

it('shows no amount when the request fails', async () => {
  api.getBetaInvitePreview.mockResolvedValue({
    success: false,
    error: 'network',
  })
  renderCredits('abc')

  await settle()
  expect(screen.getByText(NO_AMOUNT)).toBeInTheDocument()
  expect(screen.queryByText(AMOUNT)).not.toBeInTheDocument()
})

it('shows the no-amount sentence while the request is pending', () => {
  api.getBetaInvitePreview.mockReturnValue(new Promise(() => {}))
  renderCredits('abc')

  expect(screen.getByText(NO_AMOUNT)).toBeInTheDocument()
})
