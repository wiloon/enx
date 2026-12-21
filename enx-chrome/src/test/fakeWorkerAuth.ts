import { createClerkSessionChanges } from '@/lib/auth/clerk/sessionChanges'
import type {
  AuthClient,
  AuthConfig,
  WorkerAuthAdapter,
  SessionChangeListener,
} from '@/lib/auth/types'

export function fakeSession(
  subject: string | null,
  getToken: AuthClient['getToken'] = async () => null
): AuthClient {
  return {
    hasSession: () => true,
    classifySession: async () => 'present',
    subject: () => subject,
    getToken,
  }
}

export const createClient = jest.fn<Promise<AuthClient>, []>()

let listener: SessionChangeListener

export const selectWorkerAuth = jest.fn(
  (config: AuthConfig): WorkerAuthAdapter => {
    const changes = createClerkSessionChanges(config.syncHost)
    return {
      ...changes,
      openWebSignIn: openWebsite => openWebsite(),
      createClient: () => createClient(),
      registerSessionChangeListener: registered => {
        listener = registered
        changes.registerSessionChangeListener(registered)
      },
    }
  }
)

export const emitSessionChange = (): Promise<void> =>
  listener.onChange(Promise.resolve().then(listener.synchronize))
