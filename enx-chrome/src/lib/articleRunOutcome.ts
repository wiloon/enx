// Whether an article run proceeds after each step, and which EnableOutcome
// it ends with. A pure rule: processArticleContent passes plain facts and
// keeps the DOM work, requests, status reports and session lifecycle.

import { isChineseArticle } from '@/lib/articleLanguage'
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

/** Step 2: the article text's language. `skipLanguageCheck` is the one
 *  explicit "Read anyway" retry (#1866); every other run applies the rule. */
export function decideArticleText(facts: {
  text: string
  skipLanguageCheck?: boolean
}): Stop | Continue {
  return !facts.skipLanguageCheck && isChineseArticle(facts.text)
    ? stop(failed('not-english'))
    : CONTINUE
}

/** Step 3: the extracted words. A whole page of links and widgets has
 *  nothing to click (adr-034 #563). */
export function decideWords(facts: {
  wordCount: number
  wholePage: boolean
  textNodeCount: number
}): Stop | Continue {
  return facts.wordCount === 0 ||
    (facts.wholePage && facts.textNodeCount === 0)
    ? stop(failed('no-words'))
    : CONTINUE
}

/** Step 4: the review-list result. A continuing run returns `completion`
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
