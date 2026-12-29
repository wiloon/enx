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
  getSyncedClerk: (quiet?: boolean) => Promise<AuthClient>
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

type TokenRequestScope = {
  owner: string
  current: () => boolean
  report: (outcome: string) => void
}

const assertScope = (scope?: TokenRequestScope, client?: AuthClient) => {
  if (
    scope &&
    (!scope.current() || (client && client.subject() !== scope.owner))
  ) {
    throw new SessionChanged()
  }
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

  const checkSessionAgain = async (scope?: TokenRequestScope) => {
    assertScope(scope)
    resetClerkSession()
    let clerk: AuthClient
    try {
      clerk = await getSyncedClerk(Boolean(scope))
    } catch (error) {
      if (error instanceof SessionChanged) throw error
      if (scope) scope.report('session recheck failed')
      else swlog(`session recheck failed: ${String(error)}`, 'warn')
      return { sync: 'unconfirmed' as const, token: null }
    }
    assertScope(scope, clerk)
    if (!clerk.hasSession()) return { sync: 'absent' as const, token: null }
    let token: string | null
    try {
      token = await clerk.getToken({ forceRefresh: true })
    } catch (error) {
      if (scope) scope.report('fresh mint failed after recheck')
      else
        swlog(`fresh getToken() after recheck threw: ${String(error)}`, 'warn')
      return { sync: 'present' as const, token: null }
    }
    assertScope(scope, clerk)
    return { sync: 'present' as const, token }
  }

  const recheckSession = (scope?: TokenRequestScope) => {
    // A scoped mint must check its own initiating identity even on recheck.
    if (scope) return checkSessionAgain(scope)
    if (!recheckInFlight) {
      const current = checkSessionAgain().finally(() => {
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
    opts: {
      forceRefresh?: boolean
      synced?: AuthClient
      scope?: TokenRequestScope
    } = {}
  ): Promise<SessionToken> => {
    const { scope } = opts
    assertScope(scope)
    const noToken = {
      token: null,
      failedMints: 0,
      lastMintError: null,
      recheck: null,
    }
    let clerk: AuthClient
    try {
      clerk = opts.synced ?? (await getSyncedClerk(Boolean(scope)))
    } catch (error) {
      if (error instanceof SessionChanged) throw error
      if (scope) scope.report('session sync failed')
      else swlog(`getSyncedClerk failed: ${String(error)}`, 'error')
      return {
        ...noToken,
        isCurrent: capture(),
        sync: classifySessionSync({ loaded: false }),
      }
    }

    assertScope(scope, clerk)
    const isCurrent = capture()
    if (!clerk.hasSession()) return { ...noToken, isCurrent, sync: 'absent' }

    const getTokenOpts = opts.forceRefresh ? { forceRefresh: true } : undefined
    let failedMints = 0
    let lastMintError: string | null = null

    for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
      assertScope(scope, clerk)
      let token: string | null = null
      try {
        token = await clerk.getToken(getTokenOpts)
        if (!token) {
          lastMintError = 'returned null'
          if (scope) scope.report('token unavailable')
          else
            swlog(`clerk getToken() returned null (attempt ${attempt})`, 'warn')
        }
      } catch (error) {
        if (scope) scope.report('token mint failed')
        else {
          lastMintError = String(error)
          swlog(
            `clerk getToken() threw (attempt ${attempt}): ${lastMintError}`,
            'warn'
          )
        }
      }
      assertScope(scope, clerk)
      if (token)
        return {
          token,
          isCurrent,
          sync: 'present',
          failedMints,
          lastMintError,
          recheck: null,
        }
      failedMints++
      if (attempt <= delays.length) {
        await sleep(delays[attempt - 1])
      }
    }

    assertScope(scope, clerk)
    const recheck = await recheckSession(scope)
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
