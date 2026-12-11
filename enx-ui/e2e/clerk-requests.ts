// Copied in enx-chrome/e2e/clerk-requests.ts; change both together.
//
// Counts the browser's Clerk `GET /v1/client` requests (ADR-109 measurements).
// Counting only: nothing here changes a request.

import type { BrowserContext } from '@playwright/test'
import { clerkFrontendHost } from './clerk-publishable-key'

/** Attachment the fixture writes per attempt; the metrics reporter sums them. */
export const CLERK_REQUESTS_ATTACHMENT = 'clerk-client-requests'

export type ClerkRequestCounter = { count: number }

/** `GET https://<frontend host>/v1/client`, any query string. */
export function isClerkClientRequest(
  method: string,
  url: string,
  frontendHost: string
): boolean {
  if (method !== 'GET') return false
  const parsed = new URL(url)
  return parsed.hostname === frontendHost && parsed.pathname === '/v1/client'
}

/**
 * Adds the matching requests of `context` to `counter`. Call it right after
 * creating a context and before its first navigation.
 */
export function countClerkRequests(
  context: BrowserContext,
  counter: ClerkRequestCounter,
  frontendHost: string = clerkFrontendHost()
): void {
  context.on('request', (request) => {
    if (isClerkClientRequest(request.method(), request.url(), frontendHost))
      counter.count += 1
  })
}
