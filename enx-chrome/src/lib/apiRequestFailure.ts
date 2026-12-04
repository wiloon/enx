// What a failed enx-api response means to the caller of makeApiRequest.
// Pure: the caller reads the response and passes the raw pieces in.

import { isLookupQuotaExceeded, LOOKUP_QUOTA_MESSAGE } from './rateLimit'

export const SERVICE_UNAVAILABLE_MESSAGE =
  'Service temporarily unavailable. Please retry.'

// Shown when fetch itself fails (offline, DNS, host unreachable). The target
// URL and the Options hint are for developers, so they go to swlog instead.
export const NETWORK_ERROR_MESSAGE =
  "Couldn't connect to Catglish. Check your internet connection and try again."

export interface ApiRequestFailure {
  success: false
  error: string
  status: number
  code?: string
  upgrade?: true
  retryAfterMs?: number
}

export interface FailedResponse {
  status: number
  statusText: string
  /** The parsed JSON body; anything but an object counts as no body. */
  body: unknown
  /** The raw Retry-After header, in seconds when enx-api sent it. */
  retryAfter: string | null
}

const GATEWAY_ERROR_STATUSES = new Set([502, 503, 504])

// Retry-After in seconds (the only form enx-api sends), as milliseconds.
const retryAfterMs = (header: string | null): number | undefined => {
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined
}

export const mapApiRequestFailure = ({
  status,
  statusText,
  body,
  retryAfter,
}: FailedResponse): {
  result: ApiRequestFailure
  event: 'gateway 503' | 'none'
} => {
  const data: Record<string, unknown> =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : {}

  let error = `HTTP ${status}: ${statusText}`
  let worded = false
  const said = data.error || data.message
  if (said) {
    error = said as string
    worded = true
  }
  const code =
    typeof data.code === 'string' && data.code !== '' ? data.code : undefined
  // A 429 with an empty code is a coded one: only an absent code is legacy.
  const rawCode = typeof data.code === 'string' ? data.code : undefined
  if (!worded && isLookupQuotaExceeded({ status, code: rawCode })) {
    error = LOOKUP_QUOTA_MESSAGE
  }

  // A 502/503/504 that enx-api did not write itself came from the gateway in
  // front of it (Kong's "failure to get a peer from the ring-balancer"
  // during a homelab redeploy, a Cloudflare/nginx HTML page in production).
  // Its text means nothing to a reader.
  const fromApi = 'success' in data || 'error' in data
  const gateway = GATEWAY_ERROR_STATUSES.has(status) && !fromApi
  if (gateway) error = SERVICE_UNAVAILABLE_MESSAGE

  const result: ApiRequestFailure = { success: false, error, status }
  if (code) result.code = code
  if (data.upgrade === true) result.upgrade = true
  const wait = retryAfterMs(retryAfter)
  if (wait !== undefined) result.retryAfterMs = wait
  return { result, event: gateway && status === 503 ? 'gateway 503' : 'none' }
}
