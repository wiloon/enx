import { createCoalescedSync } from '@/lib/coalescedSync'
import { createSessionCookies } from '@/lib/sessionCookies'
import { registerClerkSessionCookieListener } from '@/lib/auth/clerk/sessionCookie'
import type { SessionChangeListener } from '@/lib/auth/types'

// Clerk rewrites its session cookies in bursts (#743). Keep their snapshots
// and debounce policy at the provider boundary.
export function createClerkSessionChanges(syncHost: string) {
  let listener: SessionChangeListener
  let sessionCookies = createSessionCookies()
  let cookiesSynced: string | undefined
  const makeSync = () =>
    createCoalescedSync({
      run: async () => {
        const cookies = sessionCookies.snapshot()
        const cached = listener.cachedClient()
        if (cookies === cookiesSynced && cached) return cached
        const client = await listener.synchronize()
        cookiesSynced = cookies
        return client
      },
      quietMs: 1000,
      maxWaitMs: 2000,
    })
  let sync = makeSync()

  return {
    registerSessionChangeListener: (registered: SessionChangeListener) => {
      listener = registered
      registerClerkSessionCookieListener(chrome.cookies, syncHost, change => {
        sessionCookies.record(change)
        const cached = listener.cachedClient()
        if (
          cached &&
          sessionCookies.snapshot() === cookiesSynced &&
          sync.settleNow(cached)
        )
          return Promise.resolve()
        return listener.onChange(sync.change())
      })
    },
    invalidateSessionSnapshot: () => {
      cookiesSynced = undefined
    },
    resetSessionChanges: () => {
      sessionCookies = createSessionCookies()
      cookiesSynced = undefined
      sync = makeSync()
    },
  }
}
