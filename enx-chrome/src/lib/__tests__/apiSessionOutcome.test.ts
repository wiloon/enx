import { decideSessionOutcome } from '../apiSessionOutcome'

describe('decideSessionOutcome, before sending', () => {
  it('sends when a token is available', () => {
    expect(decideSessionOutcome({ phase: 'before-send', token: true })).toBe(
      'send'
    )
  })

  it('is transient when there is no token and the answer is transient', () => {
    expect(
      decideSessionOutcome({
        phase: 'before-send',
        token: false,
        withoutToken: 'transient',
      })
    ).toBe('transient')
  })

  it('is expired when there is no token and the session was lost', () => {
    expect(
      decideSessionOutcome({
        phase: 'before-send',
        token: false,
        withoutToken: 'session-loss',
      })
    ).toBe('expired')
  })
})

describe('decideSessionOutcome, after a response', () => {
  it('replays with a fresh token on a 401 before the forced replay', () => {
    expect(
      decideSessionOutcome({
        phase: 'after-response',
        status: 401,
        forcedReplayBegan: false,
      })
    ).toBe('replayWithFreshToken')
  })

  it('is unverified on a 401 after the forced replay began (#686)', () => {
    expect(
      decideSessionOutcome({
        phase: 'after-response',
        status: 401,
        forcedReplayBegan: true,
      })
    ).toBe('unverified')
  })

  it.each([200, 201, 204, 400, 403, 404, 429, 500, 503])(
    'continues the normal response path on %i',
    (status) => {
      for (const forcedReplayBegan of [false, true]) {
        expect(
          decideSessionOutcome({
            phase: 'after-response',
            status,
            forcedReplayBegan,
          })
        ).toBe('continue')
      }
    }
  )
})
