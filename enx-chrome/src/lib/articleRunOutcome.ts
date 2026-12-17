// Whether an article run proceeds after each step, and which EnableOutcome
// it ends with. A pure rule: processArticleContent passes plain facts and
// keeps the DOM work, requests, status reports and session lifecycle.

import { ENABLE_OK, failed, type EnableOutcome } from '@/lib/enableOutcome'
import type { ReviewListLoad } from '@/lib/reviewList'

type Stop = { proceed: false; outcome: EnableOutcome }
type Continue = { proceed: true }

const stop = (outcome: EnableOutcome): Stop => ({ proceed: false, outcome })
const CONTINUE: Continue = { proceed: true }

/** Step 1: the resolved lookup area. */
export function decideLookupArea(facts: {
  nodeCount: number
}): Stop | Continue {
  return facts.nodeCount === 0 ? stop(failed('no-article-node')) : CONTINUE
}

/** Step 2: whether the lookup area contains eligible, nonblank text. */
export function decideReadableText(textNodeCount: number): Stop | Continue {
  return textNodeCount === 0 ? stop(failed('no-words')) : CONTINUE
}

/** Step 3: the review-list result. A continuing run returns `completion`
 *  after its paint and setup; `prefetchAllowed` is false unless the list
 *  loaded. An anonymous run is passed as `{ ok: true }`. */
export function decideReviewListResult(
  loaded: ReviewListLoad
):
  | Stop
  | { proceed: true; completion: EnableOutcome; prefetchAllowed: boolean } {
  if (loaded.ok) {
    return { proceed: true, completion: ENABLE_OK, prefetchAllowed: true }
  }
  switch (loaded.reason) {
    case 'session-expired':
    case 'account-disabled':
    case 'email-required':
      return stop(failed(loaded.reason))
    default:
      return {
        proceed: true,
        completion: failed(loaded.reason),
        prefetchAllowed: false,
      }
  }
}
