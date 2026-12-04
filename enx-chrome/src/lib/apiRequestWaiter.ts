// The timed retry wait of one makeApiRequest call. Created once per call; it
// owns the count of retries spent. The forced 401 replay never goes through
// it, so it leaves the count untouched.

import {
  decideApiRequestRetry,
  type ApiRequestEvent,
  type ApiRequestRetryPolicy,
} from './apiRequestRetry'

export interface RetryWaiterDeps {
  policy: ApiRequestRetryPolicy
  endpoint: string
  sleep: (ms: number) => Promise<void>
  log: (message: string, level: 'warn') => void
}

/** Waits and reports true while the policy allows another replay. */
export const createRetryWaiter = ({
  policy,
  endpoint,
  sleep,
  log,
}: RetryWaiterDeps) => {
  let retriesSpent = 0
  return async (event: ApiRequestEvent, reason: string): Promise<boolean> => {
    const decision = decideApiRequestRetry(policy, retriesSpent, event)
    if (decision === 'stop') return false
    retriesSpent++
    log(
      `${reason} from ${endpoint}, retry ${retriesSpent} in ${decision.waitMs}ms`,
      'warn'
    )
    await sleep(decision.waitMs)
    return true
  }
}
