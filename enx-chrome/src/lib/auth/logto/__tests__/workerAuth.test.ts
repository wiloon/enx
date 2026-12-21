import 'fake-indexeddb/auto'
import { serialize, deserialize } from 'node:v8'
import { deferred } from '@/test/deferred'
import {
  createDictionaryCache,
  openDictionaryCache,
} from '@/lib/dictionaryCache'
import { createLogtoWorkerAuth } from '../workerAuth'

const mockStorage = new Map<string, string>()
const mockRead = jest.fn((key: string) => mockStorage.get(key) ?? null)
const mockMint = jest.fn(async (resource: string, refresh: string) => {
  await Promise.resolve()
  if (refresh !== mockStorage.get('refresh')) throw new Error('stale refresh')
  mockStorage.set('refresh', `${refresh}-rotated`)
  return `${resource}:${refresh}`
})
const mockConfig = jest.fn()
const mockRemoteLogout = jest.fn()
const launch = jest.fn()
const redirectUri = 'https://extension.chromiumapp.org/'

jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: 'http://localhost:3000',
    environment: 'test',
    uiOrigins: [],
    auth: {},
  },
}))
jest.mock('@/lib/auth/selectWorkerAuth', () => ({
  selectWorkerAuth: () => createLogtoWorkerAuth(config),
}))

jest.mock('@logto/chrome-extension', () => ({
  __esModule: true,
  Prompt: { None: 'none' },
  default: class {
    constructor(config: unknown) {
      mockConfig(config)
    }
    adapter = { navigate: jest.fn() }
    async signIn(options: { prompt?: string; clearTokens?: boolean }) {
      if (options.clearTokens !== false) mockStorage.clear()
      await this.adapter.navigate(
        `https://auth.example/authorize?prompt=${options.prompt ?? 'login'}`,
        { for: 'sign-in' }
      )
    }
    async handleSignInCallback(url: string) {
      const params = new URL(url).searchParams
      if (params.has('error')) throw { data: { error: params.get('error') } }
      if (!params.has('sub')) throw new Error('Invalid callback')
      mockStorage.clear()
      mockStorage.set('subject', params.get('sub')!)
      mockStorage.set('refresh', 'authorized')
    }
    async signOut() {
      mockStorage.clear()
      await mockRemoteLogout()
    }
    async isAuthenticated() {
      return Boolean(mockRead('subject'))
    }
    async getIdTokenClaims() {
      return { sub: mockRead('subject') }
    }
    async getRefreshToken() {
      return mockRead('refresh')
    }
    async getAccessToken(resource: string) {
      const cached = mockRead(resource)
      if (cached) return cached
      const token = await mockMint(resource, mockRead('refresh')!)
      mockStorage.set(resource, token)
      return token
    }
    async clearAccessToken() {
      mockStorage.delete(config.resource)
    }
  },
}))

const config = {
  endpoint: 'https://auth.example',
  appId: 'extension',
  resource: 'https://api.example',
}

beforeEach(() => {
  jest.clearAllMocks()
  launch.mockReset()
  mockRemoteLogout.mockReset()
  Object.defineProperty(chrome, 'identity', {
    configurable: true,
    value: { launchWebAuthFlow: launch, getRedirectURL: () => redirectUri },
  })
  mockStorage.clear()
  mockStorage.set('subject', 'account-123')
  mockStorage.set('refresh', 'initial')
})

it('recovers the persisted subject and requests the configured API resource', async () => {
  const client = await createLogtoWorkerAuth(config).createClient()
  expect(client.hasSession()).toBe(true)
  expect(client.subject()).toBe('account-123')
  expect(await client.classifySession()).toBe('present')
  expect(await client.getToken()).toBe('https://api.example:initial')
  expect(mockConfig).toHaveBeenCalledWith({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
  })
})

it('serializes overlapping normal and forced requests across clients and preserves rotation', async () => {
  const adapter = createLogtoWorkerAuth(config)
  const first = await adapter.createClient()
  const second = await createLogtoWorkerAuth(config).createClient()
  const normal = first.getToken()
  const forced = second.getToken({ forceRefresh: true })
  expect(await normal).toBe('https://api.example:initial')
  expect(await forced).toBe('https://api.example:initial-rotated')
  expect(await first.getToken()).toBe('https://api.example:initial-rotated')
  expect(await second.getToken({ forceRefresh: true })).toBe(
    'https://api.example:initial-rotated-rotated'
  )
})

it('confirms absence only after reading empty persisted credentials', async () => {
  mockStorage.clear()
  const client = await createLogtoWorkerAuth(config).createClient()
  expect(client.hasSession()).toBe(false)
  expect(client.subject()).toBeNull()
  expect(await client.classifySession()).toBe('absent')
  expect(await client.getToken()).toBeNull()
  mockStorage.set('refresh', 'partial')
  expect(await client.classifySession()).toBe('unconfirmed')
})

it('identifies an unconfirmed observation without replacing the last confirmed session', async () => {
  const adapter = createLogtoWorkerAuth(config)
  const confirmed = await adapter.sessionView!()
  mockRead.mockImplementationOnce(() => {
    throw new Error('storage unavailable')
  })
  expect(await adapter.sessionView!()).toEqual({
    ...confirmed,
    observationFailed: true,
  })
  expect(await adapter.sessionView!()).toEqual(confirmed)
})

it('recovers a cached client after temporary initialization and storage failures', async () => {
  mockRead.mockImplementationOnce(() => {
    throw new Error('storage unavailable')
  })
  const client = await createLogtoWorkerAuth(config).createClient()
  mockRead.mockImplementationOnce(() => {
    throw new Error('storage unavailable')
  })
  expect(await client.classifySession()).toBe('unconfirmed')
  expect(await client.getToken()).toBe('https://api.example:initial')
  expect(client.subject()).toBe('account-123')
  mockRead.mockImplementationOnce(() => {
    throw new Error('storage unavailable')
  })
  expect(await client.classifySession()).toBe('unconfirmed')
  expect(client.hasSession()).toBe(true)
  expect(client.subject()).toBe('account-123')
  expect(await client.classifySession()).toBe('present')
})

it('preserves the session after a network failure and recovers it in a new worker', async () => {
  const client = await createLogtoWorkerAuth(config).createClient()
  mockMint.mockRejectedValueOnce(new Error('network unavailable'))
  await expect(client.getToken({ forceRefresh: true })).rejects.toThrow(
    'network unavailable'
  )
  expect(client.subject()).toBe('account-123')
  expect(await client.classifySession()).toBe('present')
  expect(await client.getToken()).toBe('https://api.example:initial')
  const restarted = await createLogtoWorkerAuth(config).createClient()
  expect(restarted.subject()).toBe('account-123')
  expect(await restarted.getToken({ forceRefresh: true })).toBe(
    'https://api.example:initial-rotated'
  )
})

it('coalesces silent authorization and publishes the confirmed subject', async () => {
  launch.mockResolvedValue(`${redirectUri}?sub=new-account`)
  const adapter = createLogtoWorkerAuth(config)
  const first = adapter.openWebSignIn!()
  const second = createLogtoWorkerAuth(config).openWebSignIn!()
  expect(await first).toEqual(await second)
  expect(launch).toHaveBeenCalledTimes(1)
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({
      interactive: false,
      url: expect.stringContaining('prompt=none'),
    })
  )
  expect((await adapter.createClient()).subject()).toBe('new-account')
})

it.each([
  ['cancelled', undefined],
  ['error', `${redirectUri}?invalid=true`],
])(
  'falls back only after interaction is required and preserves credentials on %s',
  async (outcome, callback) => {
    launch
      .mockResolvedValueOnce(`${redirectUri}?error=login_required`)
      .mockResolvedValueOnce(callback)
    const adapter = createLogtoWorkerAuth(config)
    const original = await adapter.sessionView!()
    expect(await adapter.openWebSignIn!()).toEqual({
      success: false,
      outcome,
      session: original,
    })
    expect(launch.mock.calls.map(([details]) => details.interactive)).toEqual([
      false,
      true,
    ])
    expect(mockStorage.get('refresh')).toBe('initial')
    expect((await adapter.createClient()).subject()).toBe('account-123')
  }
)

it('opens interactive authorization when Chrome rejects silent authorization', async () => {
  launch.mockRejectedValueOnce(
    new Error(
      'User interaction required. Try setting `abortOnLoadForNonInteractive` and ' +
        '`timeoutMsForNonInteractive` if multiple navigations are required, or if ' +
        "code is used for redirects in the authorization page after it's loaded."
    )
  )
  launch.mockImplementationOnce(async () => {
    expect(mockStorage.get('subject')).toBe('account-123')
    expect(mockStorage.get('refresh')).toBe('initial')
    return `${redirectUri}?sub=new-account`
  })
  const adapter = createLogtoWorkerAuth(config)
  expect(await adapter.openWebSignIn!()).toMatchObject({ success: true })
  expect(launch.mock.calls.map(([details]) => details.interactive)).toEqual([
    false,
    true,
  ])
  expect((await adapter.createClient()).subject()).toBe('new-account')
})

it('orders delayed authorization and token rotation before logout across clients', async () => {
  const adapter = createLogtoWorkerAuth(config)
  const client = await adapter.createClient()
  const callback = deferred<string>()
  launch.mockReturnValue(callback.promise)
  const signingIn = adapter.openWebSignIn!()
  const token = client.getToken({ forceRefresh: true })
  const cleanup = jest.fn()
  mockRemoteLogout.mockRejectedValue(new Error('remote unavailable'))
  const signingOut = createLogtoWorkerAuth(config).signOut!(cleanup)
  callback.resolve(`${redirectUri}?sub=new-account`)
  expect(await signingIn).toMatchObject({ success: true })
  expect(await token).toBe(`${config.resource}:authorized`)
  expect(await signingOut).toMatchObject({
    success: false,
    outcome: 'error',
    session: { isSignedIn: false },
  })
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(mockStorage.size).toBe(0)
  expect(
    await (await createLogtoWorkerAuth(config).createClient()).getToken()
  ).toBeNull()
})

it.each([false, true])(
  'waits for a delayed mint (forceRefresh=%s) before removing credentials',
  async forceRefresh => {
    const adapter = createLogtoWorkerAuth(config)
    const client = await adapter.createClient()
    const mintStarted = deferred<void>()
    const releaseMint = deferred<void>()
    const mint = mockMint.getMockImplementation()!
    mockMint.mockImplementationOnce(async (resource, refresh) => {
      mintStarted.resolve()
      await releaseMint.promise
      return mint(resource, refresh)
    })
    const pending = client.getToken({ forceRefresh })
    await mintStarted.promise
    const logout = createLogtoWorkerAuth(config).signOut!(jest.fn())
    releaseMint.resolve()
    expect(await pending).toBe(`${config.resource}:initial`)
    expect(await logout).toMatchObject({
      success: true,
      session: { isSignedIn: false },
    })
    expect(mockStorage.size).toBe(0)
    expect(await createLogtoWorkerAuth(config).sessionView!()).toMatchObject({
      isSignedIn: false,
    })
  }
)

it('cleans up a successful local logout even if the next storage read fails', async () => {
  const adapter = createLogtoWorkerAuth(config)
  await adapter.createClient()
  mockRemoteLogout.mockImplementationOnce(() => {
    mockRead.mockImplementationOnce(() => {
      throw new Error('storage temporarily unavailable')
    })
  })
  const cleanup = jest.fn()
  expect(await adapter.signOut!(cleanup)).toMatchObject({
    success: true,
    session: { isSignedIn: false },
  })
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(mockStorage.size).toBe(0)
  expect(await adapter.sessionView!()).toMatchObject({ isSignedIn: false })
})

it('dispatches through the actual background listener and clears local state after failed remote logout', async () => {
  globalThis.structuredClone = value => deserialize(serialize(value))
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }])
  const { makeApiRequest } = await import('@/background/background')
  const listener = (chrome.runtime.onMessage.addListener as jest.Mock).mock
    .calls[0][0]
  const send = (action: string): Promise<unknown> =>
    new Promise(resolve => listener({ action }, {}, resolve))
  const beginRequest = async () => {
    const response = deferred<{
      ok: boolean
      status: number
      json: () => Promise<unknown>
    }>()
    const sent = deferred<void>()
    global.fetch = jest.fn().mockImplementation(() => {
      sent.resolve()
      return response.promise
    })
    const pending = makeApiRequest('/api/me/preferences')
    await sent.promise
    return {
      pending,
      complete: () =>
        response.resolve({
          ok: true,
          status: 200,
          json: async () => ({ old: true }),
        }),
    }
  }
  const sameAccount = await beginRequest()
  launch.mockResolvedValue(`${redirectUri}?sub=account-123`)
  expect(await send('openWebSignIn')).toMatchObject({ success: true })
  sameAccount.complete()
  expect(await sameAccount.pending).toMatchObject({ success: true })
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: 'accountInvalidated' })
  )
  const oldRequest = await beginRequest()
  launch.mockResolvedValue(`${redirectUri}?sub=new-account`)
  expect(await send('openWebSignIn')).toMatchObject({
    success: true,
    session: { user: { id: 'new-account' } },
  })
  oldRequest.complete()
  expect(await oldRequest.pending).toMatchObject({ success: false })
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    action: 'accountInvalidated',
    cause: 'switched',
  })
  expect(await send('getAuthSession')).toMatchObject({
    isLoaded: true,
    isSignedIn: true,
    user: { id: 'new-account' },
  })
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'authSessionUpdated',
      session: expect.objectContaining({ isSignedIn: true }),
    })
  )
  const cache = createDictionaryCache(openDictionaryCache(indexedDB), Date.now)
  await cache.put('cat', {
    Id: 'cat-id',
    Key: 'cat',
    English: 'cat',
    Chinese: 'cat',
    Pronunciation: '',
    WordType: 0,
    Origin: 'ecdict',
  })
  expect(await cache.get('cat')).toBeDefined()
  mockRemoteLogout.mockRejectedValue(new Error('remote unavailable'))
  expect(await send('signOut')).toMatchObject({
    success: false,
    session: { isSignedIn: false },
  })
  expect(await cache.get('cat')).toBeUndefined()
  expect(
    jest
      .mocked(chrome.runtime.sendMessage)
      .mock.calls.filter(
        ([message]) =>
          message?.action === 'accountInvalidated' &&
          message.cause === 'signed-out'
      )
  ).toHaveLength(1)
  expect(await send('getAuthSession')).toMatchObject({
    isLoaded: true,
    isSignedIn: false,
    user: null,
  })
})
