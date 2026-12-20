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

jest.mock('@logto/chrome-extension', () => ({
  __esModule: true,
  default: class {
    constructor(config: unknown) {
      mockConfig(config)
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
