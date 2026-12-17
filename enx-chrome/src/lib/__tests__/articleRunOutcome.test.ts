import { ENABLE_OK, failed } from '@/lib/enableOutcome'
import {
  decideLookupArea,
  decideReviewListResult,
} from '@/lib/articleRunOutcome'

describe('decideLookupArea', () => {
  it('stops with no-article-node when there are no nodes', () => {
    expect(decideLookupArea({ nodeCount: 0 })).toEqual({
      proceed: false,
      outcome: failed('no-article-node'),
    })
  })

  it('continues when there are nodes', () => {
    expect(decideLookupArea({ nodeCount: 2 })).toEqual({ proceed: true })
  })
})

describe('decideReviewListResult', () => {
  it.each(['session-expired', 'account-disabled', 'email-required'] as const)(
    'stops with %s',
    reason => {
      expect(decideReviewListResult({ ok: false, reason })).toEqual({
        proceed: false,
        outcome: failed(reason),
      })
    }
  )

  it.each(['lookup-failed', 'rate-limited'] as const)(
    'continues after %s with prefetch suppressed and the failure as completion',
    reason => {
      expect(decideReviewListResult({ ok: false, reason })).toEqual({
        proceed: true,
        completion: failed(reason),
        prefetchAllowed: false,
      })
    }
  )

  it('continues after a successful list with ENABLE_OK and prefetch allowed', () => {
    expect(decideReviewListResult({ ok: true })).toEqual({
      proceed: true,
      completion: ENABLE_OK,
      prefetchAllowed: true,
    })
  })
})
