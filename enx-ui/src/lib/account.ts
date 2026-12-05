// Account deletion, disabled accounts (ADR-062) and accounts without an
// email (ADR-015).

// enx-api's 403 for an account the admin disabled (ADR-062 Decision 5).
export const ACCOUNT_DISABLED_CODE = 'account_disabled'
export const ACCOUNT_DISABLED_MESSAGE = 'This account has been disabled.'

// enx-api's 403 for a new user whose Clerk session token carries no email
// (ADR-015, 2026-10-20 note §3): the same 403-with-a-code shape as
// account_disabled. Only support can add the email, so there is nothing to
// retry and no state to latch -- just a clearer message.
export const EMAIL_REQUIRED_CODE = 'email_required'
export const EMAIL_REQUIRED_MESSAGE =
  'Your account has no email address. Contact support to add one.'

// Whether an enx-api error response says the account is disabled. Other
// 403s (e.g. "admin access required") are not.
export function isAccountDisabled(
  status: number,
  body: { code?: unknown; [key: string]: unknown } | null | undefined
): boolean {
  return status === 403 && body?.code === ACCOUNT_DISABLED_CODE
}

// Whether an enx-api error response says the account has no email address.
// Other 403s, including account_disabled, are not.
export function isEmailRequired(
  status: number,
  body: { code?: unknown; [key: string]: unknown } | null | undefined
): boolean {
  return status === 403 && body?.code === EMAIL_REQUIRED_CODE
}

// Whether the text typed to confirm a deletion is the word DELETE, the same
// rule enx-api applies (ADR-036 Decision 8): only ASCII space, tab, CR and LF
// are trimmed from both ends, and the match is case-sensitive. Not trim():
// its default set also covers U+00A0 and U+FEFF, which the server rejects.
export function deleteConfirmed(typed: string): boolean {
  return typed.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') === 'DELETE'
}

export type AdminUserAction = 'disable' | 'enable' | 'revoke-sessions'
