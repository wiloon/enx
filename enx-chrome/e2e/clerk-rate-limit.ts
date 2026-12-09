import type { createClerkClient } from '@clerk/backend'
import type { Page, Response } from '@playwright/test'
import { setTimeout as sleep } from 'node:timers/promises'

/** Longest `Retry-After` the spec waits out; anything longer fails at once. */
export const MAX_RETRY_AFTER_SECONDS = 30

function validDelay(seconds: unknown): number | undefined {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? seconds
    : undefined
}

/** A 429 from Clerk, with the endpoint path (no query string) and its delay. */
export class ClerkRateLimit extends Error {
  readonly retryAfter: number | undefined

  constructor(
    readonly endpoint: string,
    /** Seconds from `Retry-After`; undefined when missing or invalid. */
    retryAfter: number | undefined
  ) {
    const delay = validDelay(retryAfter)
    super(
      `Clerk rate-limited (429): ${endpoint}, retry-after ${
        delay === undefined ? 'unavailable' : `${delay}s`
      }`
    )
    this.name = 'ClerkRateLimit'
    this.retryAfter = delay
  }
}

/** Reads the delay out of a `Retry-After` header given in seconds. */
export function parseRetryAfter(
  header: string | undefined
): number | undefined {
  if (header === undefined || !/^\d+$/.test(header.trim())) return undefined
  return Number(header)
}

export type Wait = (ms: number) => Promise<void>

export const realWait: Wait = ms => sleep(ms)

function rateLimitOf(
  error: unknown,
  endpoint: string
): ClerkRateLimit | undefined {
  if (error instanceof ClerkRateLimit) return error
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 429
  ) {
    return new ClerkRateLimit(
      endpoint,
      (error as { retryAfter?: number }).retryAfter
    )
  }
  return undefined
}

/**
 * Runs `operation`; a first 429 whose delay is valid and at most
 * MAX_RETRY_AFTER_SECONDS waits that long and gets one retry. A second 429,
 * a longer delay or an unavailable one throws the named `ClerkRateLimit`
 * error. Any other error passes through untouched. `wait` is injected so a
 * test needs no real delay.
 */
export async function withRateLimitRetry<T>(
  operation: () => Promise<T>,
  endpoint: string,
  wait: Wait = realWait
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    const limit = rateLimitOf(error, endpoint)
    if (!limit) throw error
    if (
      limit.retryAfter === undefined ||
      limit.retryAfter > MAX_RETRY_AFTER_SECONDS
    ) {
      throw limit
    }
    await wait(limit.retryAfter * 1000)
  }
  try {
    return await operation()
  } catch (error) {
    throw rateLimitOf(error, endpoint) ?? error
  }
}

type Users = ReturnType<typeof createClerkClient>['users']
export type RetryingUsers = Pick<
  Users,
  'createUser' | 'deleteUser' | 'getUserList'
>

/**
 * The three Backend API calls the fresh-user lifecycle makes, each under
 * `withRateLimitRetry`. Opt-in: the shared fixtures keep the plain client.
 */
export function withUsersRateLimitRetry(
  users: RetryingUsers,
  wait: Wait = realWait
): RetryingUsers {
  return {
    createUser: params =>
      withRateLimitRetry(() => users.createUser(params), '/v1/users', wait),
    deleteUser: id =>
      withRateLimitRetry(() => users.deleteUser(id), `/v1/users/${id}`, wait),
    getUserList: params =>
      withRateLimitRetry(() => users.getUserList(params), '/v1/users', wait),
  }
}

/**
 * Signs in with a Backend API sign-in ticket, each half under the 429 policy.
 * The ticket request sits outside the browser observer, so its failure reaches
 * the caller as the SDK threw it.
 */
export async function signInWithTicket(
  page: Pick<Page, 'on' | 'off'>,
  frontendOrigin: string,
  createTicket: () => Promise<string>,
  signIn: (ticket: string) => Promise<void>,
  wait: Wait = realWait
): Promise<void> {
  const ticket = await withRateLimitRetry(
    createTicket,
    '/v1/sign_in_tokens',
    wait
  )
  await withRateLimitRetry(
    () =>
      withObservedRateLimit(page, frontendOrigin, () => signIn(ticket)),
    '/v1/client/sign_ins',
    wait
  )
}

/** The Frontend API origin a Clerk publishable key encodes. */
export function frontendApiOrigin(publishableKey: string): string {
  const encoded = publishableKey.split('_')[2] ?? ''
  const host = Buffer.from(encoded, 'base64')
    .toString('utf8')
    .replace(/\$$/, '')
  return `https://${host}`
}

/**
 * Runs a browser-side Clerk operation while listening on `page` for a 429
 * from the Clerk Frontend API (Clerk's route handler retries internally, so
 * only a surfaced one is seen). When the operation fails and a 429 was seen
 * during this call, throws it as a `ClerkRateLimit` with the pathname and
 * `Retry-After`; otherwise the original error. The listener is detached on
 * every path.
 */
export async function withObservedRateLimit<T>(
  page: Pick<Page, 'on' | 'off'>,
  frontendOrigin: string,
  operation: () => Promise<T>
): Promise<T> {
  let seen: ClerkRateLimit | undefined
  const onResponse = (response: Response) => {
    if (seen || response.status() !== 429) return
    const url = new URL(response.url())
    if (url.origin !== frontendOrigin) return
    seen = new ClerkRateLimit(
      url.pathname,
      parseRetryAfter(response.headers()['retry-after'])
    )
  }
  page.on('response', onResponse)
  try {
    return await operation()
  } catch (error) {
    throw seen ?? error
  } finally {
    page.off('response', onResponse)
  }
}
