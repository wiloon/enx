import { parsePositiveWholeNumber } from '@/lib/wholeNumber'
import type { AdminUserSummary } from '@/types'

// Rules behind the admin users pages (ADR-049 Decisions 2, 3 and 11), kept
// apart from React so they run in plain unit tests.

// A user's balances with the beta pool (ADR-123). beta is the spendable
// amount, 0 once empty or expired; betaExpiresAt is Unix seconds (unlike the
// trial's RFC 3339 string), null when there is no live pool.
export type AdminBalances = AdminUserSummary['balances'] & {
  beta?: number
  betaExpiresAt?: number | null
}

export type Adjustment =
  { ok: true; amount: number; reason: string } | { ok: false; error: string }

export type AdjustDirection = 'grant' | 'deduct'

// One admin grant may be at most this many credits (#1098); enx-api's
// credit.MaxAdminGrantAmount is the source of truth. Deductions are not
// capped, so a mistaken large grant can still be undone.
export const MAX_ADMIN_GRANT_AMOUNT = 10_000

export const GRANT_LIMIT_HINT = `Up to ${MAX_ADMIN_GRANT_AMOUNT.toLocaleString('en-US')} per grant.`

// Reads the grant / deduct form: a positive whole number of credits (at
// most MAX_ADMIN_GRANT_AMOUNT for a grant) and a reason, which the ledger
// keeps as the note (enx-api rejects a blank one).
export function parseAdjustment(
  direction: AdjustDirection,
  amount: string,
  reason: string
): Adjustment {
  const parsed = parsePositiveWholeNumber(amount)
  if (parsed === null) {
    return { ok: false, error: 'Enter a whole number of credits above zero.' }
  }
  if (direction === 'grant' && parsed > MAX_ADMIN_GRANT_AMOUNT) {
    return {
      ok: false,
      error: `A single grant may be at most ${MAX_ADMIN_GRANT_AMOUNT.toLocaleString('en-US')} credits.`,
    }
  }
  if (reason.trim() === '') {
    return { ok: false, error: 'A reason is required.' }
  }
  return { ok: true, amount: parsed, reason: reason.trim() }
}

// The UTC calendar day of an RFC 3339 time from enx-api, or a dash when
// there is none (a user who never signed in again).
export function utcDate(at: string | null): string {
  return at ? at.slice(0, 10) : '—'
}

// The UTC date of a Unix-seconds timestamp, as utcDate shows RFC 3339 ones.
export function utcDateFromUnix(seconds: number | null): string {
  return seconds === null
    ? '—'
    : new Date(seconds * 1000).toISOString().slice(0, 10)
}

// A deduction comes out of the top-up pool only, which may go negative
// (ADR-049 Decision 3). Returns the warning to show before confirming, or
// null when the pool covers it.
export function deductWarning(
  topupBalance: number,
  amount: number
): string | null {
  const after = topupBalance - amount
  if (after >= 0) return null
  return `This leaves the top-up balance at ${after} credits.`
}
