import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useMe } from '../useMe'
import { apiService } from '@/services/api'
import type { ApiResponse, MeData } from '@/types'

jest.mock('@/services/api', () => ({
  apiService: { getMe: jest.fn() },
}))

let mockSubject: string | null = null
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({
    isLoaded: true,
    isSignedIn: mockSubject !== null,
    subject: mockSubject,
  }),
}))

const api = apiService as jest.Mocked<typeof apiService>

const meOf = (id: string): ApiResponse<MeData> => ({
  success: true,
  data: { id } as MeData,
})

// getMe answers one call at a time, when the test says so.
function deferredMe() {
  const answers: Array<(resp: ApiResponse<MeData>) => void> = []
  api.getMe.mockImplementation(
    () =>
      new Promise<ApiResponse<MeData>>((resolve) => {
        answers.push(resolve)
      })
  )
  return {
    answer: async (n: number, id: string) => {
      await act(async () => {
        answers[n](meOf(id))
      })
    },
  }
}

function renderMe() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useMe(), { wrapper })
}

beforeEach(() => {
  jest.resetAllMocks()
  mockSubject = null
})

it('makes no request and returns no account without a subject', async () => {
  const { result } = renderMe()
  await act(async () => {})

  expect(api.getMe).not.toHaveBeenCalled()
  expect(result.current.me).toBeUndefined()
  expect(result.current.isLoading).toBe(false)
})

it('never returns the previous account after a switch, even when its request lands late', async () => {
  const { answer } = deferredMe()
  mockSubject = 'A'
  const { result, rerender } = renderMe()
  await waitFor(() => expect(api.getMe).toHaveBeenCalledTimes(1))

  mockSubject = 'B'
  rerender()
  await waitFor(() => expect(api.getMe).toHaveBeenCalledTimes(2))

  await answer(0, 'user-a')
  expect(result.current.me).toBeUndefined()

  await answer(1, 'user-b')
  await waitFor(() => expect(result.current.me?.id).toBe('user-b'))
})

it('returns no account after signing out, though the cache still holds it', async () => {
  api.getMe.mockResolvedValue(meOf('user-a'))
  mockSubject = 'A'
  const { result, rerender } = renderMe()
  await waitFor(() => expect(result.current.me?.id).toBe('user-a'))

  mockSubject = null
  rerender()

  expect(result.current.me).toBeUndefined()
})
