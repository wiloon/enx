// When makeApiRequest replays a request (ADR-059 Decision 3, ADR-079
// Decisions 1 and 4). Pure: the caller owns the timers, the counter and the
// logging.

// Waits before replaying a call that opted in with `{ retry: true }` (#133).
// Only calls safe to repeat may opt in: they can be replayed after a network
// failure or any 5xx, even when enx-api already handled the first attempt.
// The lookup GET qualifies: it only reads the Query Count, and a replay
// costs at most one more lookup against the daily quota (ADR-059 Decision
// 3). POST /api/me/word-lookups (adds to the Query Count) and AI calls
// (spend credit) must not.
export const IDEMPOTENT_RETRY_DELAYS_MS = [500, 1500]

// Waits before replaying a request the gateway answered 503 on its own, e.g.
// Kong with no ready enx-api pod during a Recreate redeploy (a few seconds).
// Only 503: the request never reached enx-api, so a replay cannot charge AI
// credit or bump a Query Count twice. A gateway 502/504 can come after
// enx-api already handled the request, so those are not replayed.
export const GATEWAY_RETRY_DELAYS_MS = [500, 1500]

export type ApiRequestEvent =
  | 'network failure'
  | '5xx'
  | 'gateway 503'
  | 'none'

export interface ApiRequestRetryPolicy {
  retry: boolean
  gatewayRetry: boolean
}

export type ApiRequestRetryDecision = { waitMs: number } | 'stop'

/** The event a response status alone gives, before its body is read. */
export const classifyStatus = (status: number): '5xx' | 'none' =>
  status >= 500 ? '5xx' : 'none'

/** Whether to replay, and after how long, given the retries already spent. */
export const decideApiRequestRetry = (
  { retry, gatewayRetry }: ApiRequestRetryPolicy,
  retriesSpent: number,
  event: ApiRequestEvent
): ApiRequestRetryDecision => {
  if (retry) {
    // The idempotent budget is shared by network failures and server
    // errors; a gateway 503 was already counted as a server error.
    if (event !== 'network failure' && event !== '5xx') return 'stop'
    return pick(IDEMPOTENT_RETRY_DELAYS_MS, retriesSpent)
  }
  if (event === 'gateway 503' && gatewayRetry) {
    return pick(GATEWAY_RETRY_DELAYS_MS, retriesSpent)
  }
  return 'stop'
}

const pick = (delays: number[], spent: number): ApiRequestRetryDecision =>
  spent < delays.length ? { waitMs: delays[spent] } : 'stop'
