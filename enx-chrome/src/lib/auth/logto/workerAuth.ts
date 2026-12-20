import LogtoClient from '@logto/chrome-extension'
import type { AuthClient, WorkerAuthAdapter } from '@/lib/auth/types'
import type { SessionSync } from '@/lib/sessionSync'

export interface LogtoAuthConfig {
  endpoint: string
  appId: string
  resource: string
}

// The SDK persists tokens by app ID. Clearing its cache and refreshing must
// be ordered with every other mint using that storage, including other adapters.
const tokenQueues = new Map<string, Promise<unknown>>()

export function createLogtoWorkerAuth(
  config: LogtoAuthConfig
): WorkerAuthAdapter {
  const createSdk = () =>
    new LogtoClient({
      endpoint: config.endpoint,
      appId: config.appId,
      resources: [config.resource],
    })
  let subject: string | null = null
  let sync: SessionSync = 'unconfirmed'
  const observe = async () => {
    try {
      const sdk = createSdk()
      if (await sdk.isAuthenticated()) {
        const claims = await sdk.getIdTokenClaims()
        if (!claims.sub) throw new Error('Missing authenticated subject')
        subject = claims.sub
        sync = 'present'
      } else if (await sdk.getRefreshToken()) {
        sync = 'unconfirmed'
      } else {
        subject = null
        sync = 'absent'
      }
    } catch {
      sync = 'unconfirmed'
    }
    return sync
  }
  const client: AuthClient = {
    hasSession: () => subject !== null,
    subject: () => subject,
    classifySession: observe,
    getToken: ({ forceRefresh } = {}) => {
      const pending = tokenQueues.get(config.appId) ?? Promise.resolve()
      const next = pending
        .catch(() => {})
        .then(async () => {
          // A new SDK view reads the latest persisted cache after another client
          // has refreshed it. The SDK owns token storage and credential rotation.
          if ((await observe()) !== 'present') return null
          const tokenSdk = createSdk()
          if (forceRefresh) await tokenSdk.clearAccessToken()
          return tokenSdk.getAccessToken(config.resource)
        })
      tokenQueues.set(config.appId, next)
      return next.finally(() => {
        if (tokenQueues.get(config.appId) === next)
          tokenQueues.delete(config.appId)
      })
    },
  }
  return {
    createClient: async () => {
      await observe()
      return client
    },
    registerSessionChangeListener: () => {},
    invalidateSessionSnapshot: () => {},
    resetSessionChanges: () => {},
  }
}
