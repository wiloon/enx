import { parseJoinCreditsExpiryDays } from '../adminBeta'

describe('parseJoinCreditsExpiryDays', () => {
  it.each([
    ['1', 1],
    ['30', 30],
    ['365', 365],
  ])('accepts %j', (text, days) => {
    expect(parseJoinCreditsExpiryDays(text)).toBe(days)
  })

  it.each(['', '  ', '0', '366', '1.5', '1e2', '-1', '+5', 'abc'])(
    'rejects %j',
    (text) => {
      expect(parseJoinCreditsExpiryDays(text)).toBeNull()
    }
  )
})
