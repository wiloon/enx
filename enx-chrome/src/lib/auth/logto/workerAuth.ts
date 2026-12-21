import LogtoClient, { Prompt } from '@logto/chrome-extension'
import type {
  AuthClient,
  AuthSessionView,
  AuthorizationOutcome,
  SessionChangeListener,
  WorkerAuthAdapter,
} from '@/lib/auth/types'
import type { SessionSync } from '@/lib/sessionSync'

export interface LogtoAuthConfig {
  endpoint: string
  appId: string
  resource: string
}

// The SDK persists tokens by app ID. Clearing its cache and refreshing must
// be ordered with every other mint using that storage, including other adapters.
const tokenQueues = new Map<string, Promise<unknown>>()
const signIns = new Map<string, Promise<AuthorizationOutcome>>()

export function createLogtoWorkerAuth(config: LogtoAuthConfig) {
  const createSdk = () =>
    new LogtoClient({
      endpoint: config.endpoint,
      appId: config.appId,
      resources: [config.resource],
    })
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = tokenQueues.get(config.appId) ?? Promise.resolve()
    const next = pending.catch(() => {}).then(operation)
    tokenQueues.set(config.appId, next)
    return next.finally(() => {
      if (tokenQueues.get(config.appId) === next)
        tokenQueues.delete(config.appId)
    })
  }
  let listener: SessionChangeListener | undefined
  let view: AuthSessionView = {
    isLoaded: false,
    isSignedIn: false,
    user: null,
    sessionId: null,
  }
  let subject: string | null = null
  let sync: SessionSync = 'unconfirmed'
  const confirmAbsent = () => {
    subject = null
    view = { isLoaded: true, isSignedIn: false, user: null, sessionId: null }
    sync = 'absent'
  }
  const observe = async () => {
    try {
      const sdk = createSdk()
      if (await sdk.isAuthenticated()) {
        const claims = await sdk.getIdTokenClaims()
        if (!claims.sub) throw new Error('Missing authenticated subject')
        subject = claims.sub
        view = {
          isLoaded: true,
          isSignedIn: true,
          sessionId: null,
          user: {
            id: claims.sub,
            fullName: claims.name ?? null,
            username: claims.username ?? null,
            primaryEmail: claims.email ?? null,
          },
        }
        sync = 'present'
      } else if (await sdk.getRefreshToken()) {
        sync = 'unconfirmed'
      } else {
        confirmAbsent()
      }
    } catch {
      sync = 'unconfirmed'
    }
    return sync
  }
  const sessionView = (): AuthSessionView =>
    sync === 'unconfirmed' ? { ...view, observationFailed: true } : view
  const client: AuthClient = {
    hasSession: () => subject !== null,
    subject: () => subject,
    classifySession: () => enqueue(observe),
    getToken: ({ forceRefresh } = {}) =>
      enqueue(async () => {
        if ((await observe()) !== 'present') return null
        const tokenSdk = createSdk()
        if (forceRefresh) await tokenSdk.clearAccessToken()
        return tokenSdk.getAccessToken(config.resource)
      }),
  }
  const publish = async (operation: Promise<AuthorizationOutcome>) => {
    const notification = listener?.onChange(
      operation.then(() => listener!.synchronize())
    )
    const outcome = await operation
    await notification
    return outcome
  }
  const authorize = async (interactive: boolean) => {
    const sdk = createSdk()
    sdk.adapter.navigate = async url => {
      const callback = await chrome.identity.launchWebAuthFlow({
        url,
        interactive,
      })
      if (!callback)
        throw new Error(interactive ? 'cancelled' : 'interaction_required')
      await sdk.handleSignInCallback(callback)
    }
    await sdk.signIn({
      redirectUri: chrome.identity.getRedirectURL(),
      clearTokens: false,
      ...(interactive ? {} : { prompt: Prompt.None }),
    })
  }
  const reason = (error: unknown): string => {
    if (
      typeof error === 'object' &&
      error !== null &&
      'data' in error &&
      error.data
    )
      return reason(error.data)
    if (typeof error === 'object' && error !== null && 'error' in error)
      return String(error.error)
    return error instanceof Error ? error.message : String(error)
  }
  const runSignIn = async (): Promise<AuthorizationOutcome> => {
    await observe()
    try {
      try {
        await authorize(false)
      } catch (error) {
        const message = reason(error)
        if (
          ![
            'login_required',
            'interaction_required',
            'consent_required',
            'account_selection_required',
          ].includes(message) &&
          !message.startsWith('User interaction required')
        )
          throw error
        await authorize(true)
      }
      if ((await observe()) !== 'present')
        throw new Error('Unconfirmed session')
      return { success: true, session: sessionView() }
    } catch (error) {
      return {
        success: false,
        outcome: [
          'cancelled',
          'The user did not approve access.',
          'The user closed the window.',
        ].includes(reason(error))
          ? 'cancelled'
          : 'error',
        session: sessionView(),
      }
    }
  }

  return {
    createClient: async () => {
      await enqueue(observe)
      return client
    },
    openWebSignIn: () => {
      const existing = signIns.get(config.appId)
      if (existing) return existing
      const current = publish(enqueue(runSignIn)).finally(() => {
        if (signIns.get(config.appId) === current) signIns.delete(config.appId)
      })
      signIns.set(config.appId, current)
      return current
    },
    sessionView: async () => {
      await enqueue(observe)
      return sessionView()
    },
    signOut: cleanup => {
      signIns.delete(config.appId)
      return publish(
        enqueue(async () => {
          let failed = false
          try {
            await createSdk().signOut(chrome.identity.getRedirectURL())
            // A completed SDK logout guarantees local token removal.
            confirmAbsent()
          } catch {
            failed = true
            await observe()
          }
          if (sync === 'absent') await cleanup()
          else failed = true
          return failed
            ? { success: false, outcome: 'error', session: sessionView() }
            : { success: true, session: sessionView() }
        })
      )
    },
    registerSessionChangeListener: registered => {
      listener = registered
    },
    invalidateSessionSnapshot: () => {},
    resetSessionChanges: () => {},
  } satisfies WorkerAuthAdapter
}
