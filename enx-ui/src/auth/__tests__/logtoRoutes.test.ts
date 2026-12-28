/** @jest-environment node */
import { NextRequest, type NextFetchEvent } from 'next/server'
import { GET, POST } from '@/app/auth/logto/[action]/route'
import proxy from '@/proxy'
import { withServerEnv } from '@/test/serverEnv'

const handleSignIn = jest.fn()
const handleSignInCallback = jest.fn()
const handleSignOut = jest.fn()
const getLogtoContext = jest.fn()
const getAccessToken = jest.fn()
jest.mock(
  '@logto/next/server-actions',
  () => ({
    __esModule: true,
    default: jest.fn(() => ({
      handleSignIn,
      handleSignInCallback,
      handleSignOut,
      getLogtoContext,
    })),
    getAccessToken: (...args: unknown[]) => getAccessToken(...args),
  }),
  { virtual: true }
)
jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))
withServerEnv({
  EDITION: 'cn',
  AUTH_PROVIDER: 'logto',
  LOGTO_ENDPOINT: 'https://auth.example.test',
  LOGTO_APP_ID: 'app-id',
  LOGTO_APP_SECRET: 'test-secret',
  LOGTO_COOKIE_SECRET: 'a'.repeat(32),
  LOGTO_BASE_URL: 'https://enx.example.test',
  LOGTO_API_RESOURCE: 'https://api.example.test',
  API_BASE_URL: 'https://api.example.test',
})
const req = (path: string) => new NextRequest(`https://enx.example.test${path}`)
const context = (action: string) => ({ params: Promise.resolve({ action }) })
beforeEach(() => {
  for (const mock of [
    handleSignIn,
    handleSignInCallback,
    handleSignOut,
    getLogtoContext,
    getAccessToken,
  ])
    mock.mockReset()
})

it.each([
  [
    'sign-in',
    'signIn',
    'true',
    'cn',
    '/extension/connected',
    '/extension/connected',
  ],
  ['sign-up', 'signUp', 'true', 'cn', '//external.example', '/app'],
  ['sign-in', 'signIn', undefined, 'cn', '/\\external.example', '/app'],
  ['sign-up', 'signUp', 'false', 'cn', '/pricing', '/pricing'],
  ['sign-in', 'signIn', 'true', 'global', 'https://external.example', '/app'],
])(
  '%s (%s, flag %s, edition %s) validates return path %s',
  async (action, interactionMode, flag, edition, target, destination) => {
    process.env.EDITION = edition
    if (flag === undefined) delete process.env.LOGTO_WECHAT_ENABLED
    else process.env.LOGTO_WECHAT_ENABLED = flag
    process.env.LOGTO_WECHAT_IDP_NAME = 'wechat-web-test'
    handleSignIn.mockResolvedValue({ url: 'https://auth.example.test/sign-in' })
    const result = await GET(
      req(`/auth/logto/${action}?redirect_url=${encodeURIComponent(target)}`),
      context(action)
    )
    expect(result.headers.get('location')).toBe(
      'https://auth.example.test/sign-in'
    )
    expect(handleSignIn).toHaveBeenCalledWith({
      redirectUri: 'https://enx.example.test/auth/logto/callback',
      postRedirectUri: `https://enx.example.test${destination}`,
      interactionMode,
      ...(flag === 'true' && edition === 'cn'
        ? { directSignIn: { method: 'social', target: 'wechat-web-test' } }
        : {}),
    })
    handleSignInCallback.mockResolvedValue(
      `https://enx.example.test${destination}`
    )
    const callback = await GET(
      req('/auth/logto/callback?code=test&state=state'),
      context('callback')
    )
    expect(callback.headers.get('location')).toBe(
      `https://enx.example.test${destination}`
    )
    expect(handleSignInCallback).toHaveBeenCalledWith(
      'https://enx.example.test/auth/logto/callback?code=test&state=state'
    )
  }
)

it('reports callback failure without exposing the provider error', async () => {
  handleSignInCallback.mockRejectedValue(new Error('internal details'))
  const result = await GET(
    req('/auth/logto/callback?error=invalid'),
    context('callback')
  )
  expect(result.status).toBe(400)
  expect(await result.text()).not.toContain('internal details')
})

it.each(['clerk', 'none'])(
  'guards both Logto entry routes under %s',
  async (provider) => {
    process.env.AUTH_PROVIDER = provider
    process.env.LOGTO_WECHAT_ENABLED = 'true'
    for (const action of ['sign-in', 'sign-up']) {
      const result = await GET(req(`/auth/logto/${action}`), context(action))
      expect(result.status).toBe(404)
    }
    expect(handleSignIn).not.toHaveBeenCalled()
  }
)

it('returns the selected authenticated session and resource access token, and signs out through the SDK', async () => {
  getLogtoContext.mockResolvedValue({
    isAuthenticated: true,
    claims: { sub: 'abc', name: 'Dev' },
  })
  expect(
    await (await GET(req('/auth/logto/session'), context('session'))).json()
  ).toEqual({ subject: 'abc', name: 'Dev' })
  getAccessToken.mockResolvedValueOnce('first').mockResolvedValueOnce('renewed')
  for (const token of ['first', 'renewed']) {
    const result = await POST(req('/auth/logto/token'), context('token'))
    expect(await result.json()).toEqual({ token })
    expect(result.headers.get('cache-control')).toContain('no-store')
  }
  expect(getAccessToken).toHaveBeenCalledWith(
    expect.objectContaining({ appId: 'app-id' }),
    'https://api.example.test'
  )
  handleSignOut.mockResolvedValue('https://auth.example.test/sign-out')
  expect(
    (await GET(req('/auth/logto/sign-out'), context('sign-out'))).headers.get(
      'location'
    )
  ).toBe('https://auth.example.test/sign-out')
  getLogtoContext.mockResolvedValue({ isAuthenticated: false })
  expect(
    await (await GET(req('/auth/logto/session'), context('session'))).json()
  ).toEqual({ subject: null })
})

it('routes local auth requests without changing API forwarding or China review restrictions', async () => {
  const event = {} as NextFetchEvent
  expect(
    (await proxy(req('/auth/logto/callback'), event))?.headers.get(
      'x-middleware-next'
    )
  ).toBe('1')
  expect(
    (await proxy(req('/api/me'), event))?.headers.get('x-middleware-rewrite')
  ).toBe('https://api.example.test/api/me')
  process.env.AUTH_PROVIDER = 'none'
  expect((await proxy(req('/auth/logto/session'), event))?.status).toBe(404)
  expect(
    (await GET(req('/auth/logto/session'), context('session'))).status
  ).toBe(404)
  expect((await proxy(req('/sign-in'), event))?.headers.get('location')).toBe(
    'https://enx.example.test/'
  )
})
