// What the closed-beta claim page (/join/[token], ADR-102) tells the visitor.
// One pure mapping from the API's answers to a notice key; the page looks the
// localised copy up under BetaJoin.notice.<key>. No React, fetch or DOM here.

// The invite states enx-api reports, other than `claimable`. GET sends them as
// `state` (HTTP 200), POST as `code` (404, 409 or 503).
export const BETA_REFUSALS = [
  'not_found',
  'revoked',
  'expired',
  'full',
  'program_ended',
  'wrong_email',
  'already_member',
  'already_claimed',
  'unavailable',
] as const
export type BetaRefusal = (typeof BETA_REFUSALS)[number]

// Notices that come from the account or the transport, not the invite.
export type BetaFailureNotice =
  | 'account_disabled'
  | 'email_required'
  | 'sign_in_again'
  | 'deletion_in_progress'
  | 'retry'

export type BetaNotice = BetaRefusal | BetaFailureNotice | 'membership_ended'

function isRefusal(value: unknown): value is BetaRefusal {
  return (BETA_REFUSALS as readonly unknown[]).includes(value)
}

// One mapping for the signed-in GET `state` and the claim POST `code`.
// `already_claimed` names a membership that ended only when
// `membershipEndReason` is exactly "removed"; any other value, including
// none, stays the generic already-joined refusal. Other codes ignore it.
export function noticeOfInviteAnswer(
  code: unknown,
  membershipEndReason: unknown
): BetaNotice | null {
  if (code === 'already_claimed') {
    return membershipEndReason === 'removed'
      ? 'membership_ended'
      : 'already_claimed'
  }
  return isRefusal(code) ? code : null
}

// The GET answer's `state`: claimable, a refusal, or (anything else) a
// response the page does not know, which counts as a failure to retry.
export function noticeOfPreview(
  state: unknown,
  membershipEndReason?: unknown
): 'claimable' | BetaNotice {
  if (state === 'claimable') return 'claimable'
  return noticeOfInviteAnswer(state, membershipEndReason) ?? 'retry'
}

// A failed call (GET or POST), as the API client reports it. `accountDisabled`
// is the client's latch: once set, calls fail without reaching the server and
// carry no status or code.
export function noticeOfFailure(
  resp: {
    status?: number
    code?: string
    error?: string
    membershipEndReason?: unknown
  },
  { accountDisabled }: { accountDisabled: boolean }
): BetaNotice {
  if (accountDisabled || resp.code === 'account_disabled') {
    return 'account_disabled'
  }
  if (resp.code === 'email_required') return 'email_required'
  if (resp.status === 401) return 'sign_in_again'
  if (resp.code === 'deletion_in_progress') return 'deletion_in_progress'
  return noticeOfInviteAnswer(resp.code, resp.membershipEndReason) ?? 'retry'
}

// Where sign-in and sign-up send the visitor back to: the exact invite.
export function betaJoinReturnPath(token: string): string {
  return `/join/${encodeURIComponent(token)}`
}
