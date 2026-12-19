import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getAuthAdapter } from '..'
import { useAuthContext } from '../context'
import ApiAuthBridge from '@/providers/ApiAuthBridge'
import { apiService } from '@/services/api'
import { withServerEnv } from '@/test/serverEnv'

jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))
withServerEnv({ EDITION: 'cn', AUTH_PROVIDER: 'logto' })

const originalFetch = global.fetch
const response = (body: unknown, ok = true) => ({ ok, json: async () => body })
afterEach(() => {
  global.fetch = originalFetch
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
    await screen.findByText('signed out')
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
