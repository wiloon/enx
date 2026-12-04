// What a request's session state means for makeApiRequest. Pure: the caller
// reads the token, the response and the replay flag and passes them in.

import type { NoTokenOutcome } from './sessionSync'

export type SessionOutcomeInput =
  | {
      phase: 'before-send'
      token: true
    }
  | {
      phase: 'before-send'
      token: false
      /** outcomeWithoutToken(session.recheck ?? session.sync) */
      withoutToken: NoTokenOutcome
    }
  | {
      phase: 'after-response'
      status: number
      /** Whether this request already began its forced 401 replay. */
      forcedReplayBegan: boolean
    }

export type SessionOutcome =
  | 'send'
  | 'transient'
  | 'expired'
  | 'replayWithFreshToken'
  // A 401 on the replay was refused with a freshly minted token (#686).
  | 'unverified'
  // Not a session matter: take the normal response path.
  | 'continue'

export const decideSessionOutcome = (
  input: SessionOutcomeInput
): SessionOutcome => {
  if (input.phase === 'before-send') {
    if (input.token) return 'send'
    return input.withoutToken === 'transient' ? 'transient' : 'expired'
  }
  if (input.status !== 401) return 'continue'
  return input.forcedReplayBegan ? 'unverified' : 'replayWithFreshToken'
}
