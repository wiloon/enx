import type { AuthClient } from '@/lib/auth'
import { classifySessionSync, type SessionSync } from '@/lib/sessionSync'

// Thrown when a newer Clerk check or an account change superseded the one in
// progress; callers join the latest check or fence the request.
export class SessionChanged extends Error {
  constructor() {
    super('Session changed')
  }
}

// What getSessionToken found: the first sync, and the recheck when every mint
// failed. Without a token, the request decides on the latest of them (#688).
export type SessionToken = {
  token: string | null
  isCurrent: () => boolean
  sync: SessionSync
  failedMints: number
  lastMintError: string | null
  recheck: SessionSync | null
}

export interface SessionTokenSourceDeps {
  getSyncedClerk: () => Promise<AuthClient>
  resetClerkSession: () => void
  // Late-bound by the caller so each capture uses the current account session.
  capture: () => () => boolean
  sleep: (ms: number) => Promise<void>
  swlog: (message: string, level?: 'warn' | 'error') => void
  // getToken() can also fail transiently on its own: the session exists but
  // the short-lived JWT needs refreshing and that Frontend API call blips.
  // Retry a couple of times before giving up and rechecking the session (#688).
  getTokenRetryDelaysMs: readonly number[]
}

export function createSessionTokenSource(deps: SessionTokenSourceDeps) {
  const { getSyncedClerk, resetClerkSession, capture, sleep, swlog } = deps
  const delays = deps.getTokenRetryDelaysMs

  // A session whose mints all failed is rechecked once from scratch: one
  // reset and sync, then one fresh mint, shared by every caller waiting on it.
  let recheckInFlight: Promise<{
    sync: SessionSync
    token: string | null
  }> | null = null

  const recheckSession = () => {
    if (!recheckInFlight) {
      const current = (async () => {
        resetClerkSession()
        let clerk: AuthClient
        try {
          clerk = await getSyncedClerk()
        } catch (error) {
          if (error instanceof SessionChanged) throw error
          swlog(`session recheck failed: ${String(error)}`, 'warn')
          return { sync: 'unconfirmed' as const, token: null }
        }
        if (!clerk.hasSession()) {
          return { sync: 'absent' as const, token: null }
        }
        try {
          const token = await clerk.getToken({ forceRefresh: true })
          return { sync: 'present' as const, token }
        } catch (error) {
          swlog(
            `fresh getToken() after recheck threw: ${String(error)}`,
            'warn'
          )
          return { sync: 'present' as const, token: null }
        }
      })().finally(() => {
        if (recheckInFlight === current) recheckInFlight = null
      })
      recheckInFlight = current
    }
    return recheckInFlight
  }

  // A 401 can mean the worker was suspended while its cached token expired.
  // A forced refresh asks the provider for a fresh token before deciding
  // whether the session has ended.
  // `synced` is a client a cookie-change sync already settled on; its caller
  // waited for it, so it is not synced again.
  const getSessionToken = async (
    opts: { forceRefresh?: boolean; synced?: AuthClient } = {}
  ): Promise<SessionToken> => {
    const noToken = {
      token: null,
      failedMints: 0,
      lastMintError: null,
      recheck: null,
    }
    let clerk: AuthClient
    try {
      clerk = opts.synced ?? (await getSyncedClerk())
    } catch (error) {
      if (error instanceof SessionChanged) throw error
      swlog(`getSyncedClerk failed: ${String(error)}`, 'error')
      return {
        ...noToken,
        isCurrent: capture(),
        sync: classifySessionSync({ loaded: false }),
      }
    }

    const isCurrent = capture()
    if (!clerk.hasSession()) return { ...noToken, isCurrent, sync: 'absent' }

    const getTokenOpts = opts.forceRefresh ? { forceRefresh: true } : undefined
    let failedMints = 0
    let lastMintError: string | null = null

    for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
      try {
        const token = await clerk.getToken(getTokenOpts)
        if (token) {
          return {
            token,
            isCurrent,
            sync: 'present',
            failedMints,
            lastMintError,
            recheck: null,
          }
        }
        lastMintError = 'returned null'
        swlog(`clerk getToken() returned null (attempt ${attempt})`, 'warn')
      } catch (error) {
        lastMintError = String(error)
        swlog(
          `clerk getToken() threw (attempt ${attempt}): ${String(error)}`,
          'warn'
        )
      }
      failedMints++
      if (attempt <= delays.length) {
        await sleep(delays[attempt - 1])
      }
    }

    const recheck = await recheckSession()
    return {
      token: recheck.token,
      isCurrent,
      sync: 'present',
      failedMints,
      lastMintError,
      recheck: recheck.sync,
    }
  }

  return { getSessionToken }
}
