import { createClerkClient } from '@clerk/chrome-extension/client'
import { classifyLoadedClerk } from '@/lib/auth/clerk/clerkSessionSync'
import { createClerkSessionChanges } from '@/lib/auth/clerk/sessionChanges'
import { clerkSubject } from '@/lib/auth/clerk/subject'
import type { ClerkAuthConfig } from '@/lib/auth/config'
import type { WorkerAuthAdapter } from '@/lib/auth/types'

export function createClerkWorkerAuth(
  config: ClerkAuthConfig
): WorkerAuthAdapter {
  return {
    ...createClerkSessionChanges(config.syncHost),
    openWebSignIn: openWebsite => openWebsite(),
    createClient: async () => {
      const client = await createClerkClient({
        publishableKey: config.publishableKey,
        syncHost: config.syncHost,
        background: true,
      })
      return {
        hasSession: () => Boolean(client.session),
        classifySession: () => classifyLoadedClerk(client),
        subject: () => clerkSubject(client),
        sessionId: () => client.session?.id ?? null,
        getToken: async ({ forceRefresh } = {}) =>
          (await client.session?.getToken(
            forceRefresh ? { skipCache: true } : undefined
          )) ?? null,
      }
    },
  }
}
