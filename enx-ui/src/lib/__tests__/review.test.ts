import { answerOutcome } from '../review'

it('advances only after an accepted answer', () => {
  expect(answerOutcome(false)).toBe('retry')
  expect(answerOutcome(true)).toBe('advance')
})

it.each([
  [true, 0, undefined],
  [false, undefined, 'review_daily_limit_reached'],
  [false, undefined, 'not_due'],
  [false, undefined, 'not_found'],
])(
  'reloads after answer success=%s, remaining=%s, code=%s',
  (success, remaining, code) => {
    expect(answerOutcome(success, remaining, code)).toBe('reload')
  }
)

it('allows retrying a rate-limited answer', () => {
  expect(answerOutcome(false, undefined, 'too_many_requests')).toBe('retry')
})
