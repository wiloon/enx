import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getAuthAdapter } from '..'
import { useAuthContext } from '../context'
import ApiAuthBridge from '@/providers/ApiAuthBridge'
import { apiService } from '@/services/api'
import AppLayout from '@/app/(default)/(app)/layout'
import { IntlWrapper } from '@/test-utils/intl'
import { redirectTo } from '@/lib/navigation'
import { withServerEnv } from '@/test/serverEnv'

jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))
jest.mock('@/lib/navigation', () => ({ redirectTo: jest.fn() }))
jest.mock('@/components/app/AppShell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}))
withServerEnv({ EDITION: 'cn', AUTH_PROVIDER: 'logto' })

const originalFetch = global.fetch
const response = (body: unknown, ok = true) => ({ ok, json: async () => body })
afterEach(() => {
  global.fetch = originalFetch
  jest.clearAllMocks()
})

function Consumer() {
  const auth = useAuthContext()
  return (
    <>
      <button onClick={() => void auth.logout()}>Log out</button>
      <span>
        {auth.isLoaded
          ? auth.isSignedIn
            ? `${auth.user?.username}|${auth.user?.email}`
            : 'signed out'
          : 'loading'}
      </span>
    </>
  )
}

it('loads a signed-in email-less session from the selected adapter', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue(response({ subject: 'abcdefgh', name: 'Dev' }))
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="en">
      <Consumer />
    </Provider>
  )
  expect(screen.getByText('loading')).toBeInTheDocument()
  expect(await screen.findByText('Dev|')).toBeInTheDocument()
})

it('loads signed out when the session has no subject', async () => {
  global.fetch = jest.fn().mockResolvedValue(response({ subject: null }))
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="en">
      <Consumer />
    </Provider>
  )
  expect(await screen.findByText('signed out')).toBeInTheDocument()
})

it('sends resource bearer tokens before and after renewal, and no stale token on failure', async () => {
  const tokenResponses = ['first', 'renewed', null]
  const fetchStub = jest.fn(async (url: string) => {
    if (url === '/auth/logto/session')
      return response({ subject: 'abcdefgh', name: 'Dev' })
    if (url === '/auth/logto/token') {
      const token = tokenResponses.shift()
      return response({ token }, Boolean(token))
    }
    return response({})
  })
  global.fetch = fetchStub as unknown as typeof fetch
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="en">
      <Consumer />
      <ApiAuthBridge />
    </Provider>
  )
  await waitFor(() => expect(screen.getByText('Dev|')).toBeInTheDocument())
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await apiService.getMe()
    })
  const apiCalls = (
    fetchStub.mock.calls as unknown as [string, RequestInit][]
  ).filter(([url]) => url.endsWith('/api/me'))
  expect(
    apiCalls.map(
      ([, init]) => (init.headers as Record<string, string>).Authorization
    )
  ).toEqual(['Bearer first', 'Bearer renewed', undefined])
})

it('stops sending API tokens immediately on sign-out', async () => {
  const fetchStub = jest.fn(async (url: string) => {
    if (url === '/auth/logto/session')
      return response({ subject: 'abcdefgh', name: 'Dev' })
    if (url === '/auth/logto/token') return response({ token: 'first' })
    return response({})
  })
  global.fetch = fetchStub as unknown as typeof fetch
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="en">
      <Consumer />
      <ApiAuthBridge />
    </Provider>
  )
  await screen.findByText('Dev|')
  await apiService.getMe()
  // jsdom cannot navigate to the hosted sign-out endpoint.
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    fireEvent.click(screen.getByText('Log out'))
    await screen.findByText('loading')
    await apiService.getMe()
    const calls = (
      fetchStub.mock.calls as unknown as [string, RequestInit][]
    ).filter(([url]) => url.endsWith('/api/me'))
    expect(
      calls.map(
        ([, init]) => (init.headers as Record<string, string>).Authorization
      )
    ).toEqual(['Bearer first', undefined])
  } finally {
    error.mockRestore()
  }
})

it('preserves the forced extension destination over the feedback destination', () => {
  const { SignInBody } = getAuthAdapter()
  const body = SignInBody as (props: {
    forceRedirectUrl: string
    redirectUrl: string
  }) => unknown
  expect(() =>
    body({ forceRedirectUrl: '/extension/connected', redirectUrl: '/pricing' })
  ).toThrow(
    expect.objectContaining({
      digest: expect.stringContaining(
        '/auth/logto/sign-in?redirect_url=%2Fextension%2Fconnected'
      ),
    })
  )
})

it('gates the app during logout until a pending refresh finishes', async () => {
  let finish!: (value: ReturnType<typeof response>) => void
  const refresh = new Promise<ReturnType<typeof response>>((resolve) => {
    finish = resolve
  })
  const fetchStub = jest.fn(async (url: string) => {
    if (url === '/auth/logto/session')
      return response({ subject: 'abcdefgh', name: 'Dev' })
    if (url === '/auth/logto/token') return refresh
    return response({})
  })
  global.fetch = fetchStub as unknown as typeof fetch
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="en">
      <ApiAuthBridge />
      <AppLayout>
        <Consumer />
      </AppLayout>
    </Provider>,
    { wrapper: IntlWrapper() }
  )
  await screen.findByText('Dev|')
  const request = apiService.getMe()
  await waitFor(() =>
    expect(fetchStub).toHaveBeenCalledWith(
      '/auth/logto/token',
      expect.anything()
    )
  )
  fireEvent.click(screen.getByText('Log out'))
  expect(screen.getByText('Loading...')).toBeInTheDocument()
  await apiService.getMe()
  expect(redirectTo).not.toHaveBeenCalled()
  await act(async () => {
    finish(response({ token: 'stale' }))
    await request
  })
  expect(redirectTo).toHaveBeenCalledTimes(1)
  expect(redirectTo).toHaveBeenCalledWith('/auth/logto/sign-out')
  const calls = (
    fetchStub.mock.calls as unknown as [string, RequestInit][]
  ).filter(([url]) => url.endsWith('/api/me'))
  expect(
    calls.map(
      ([, init]) => (init.headers as Record<string, string>).Authorization
    )
  ).toEqual([undefined, undefined])
})
