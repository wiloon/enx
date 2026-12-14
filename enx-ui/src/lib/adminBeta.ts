import { parsePositiveWholeNumber } from '@/lib/wholeNumber'
import { fromLocalISODate, toLocalISODate } from '@/lib/statsWindow'
import type { JoinCreditsExpiry } from '@/types/adminBeta'

// A program's join credits are a whole number in this range; enx-api's
// beta.MaxJoinCredits is the source of truth (ADR-115).
export const MIN_JOIN_CREDITS = 1
export const MAX_JOIN_CREDITS = 5000

// The amount typed in the create form when it is valid, else null.
export function parseJoinCredits(text: string): number | null {
  const n = parsePositiveWholeNumber(text)
  return n !== null && n <= MAX_JOIN_CREDITS ? n : null
}

// A credit's expiry is 1 to MAX_EXPIRY_DAYS days after the member joins;
// enx-api's beta/expiry.go is the source of truth (ADR-123 Decision 4).
export const MAX_EXPIRY_DAYS = 365

// The days typed in the create form when valid (decimal digits only), else null.
export function parseJoinCreditsExpiryDays(text: string): number | null {
  const n = parsePositiveWholeNumber(text)
  return n !== null && n <= MAX_EXPIRY_DAYS ? n : null
}

// The list wording for a program's credit expiry; a missing field reads as never.
export function joinCreditsExpiryLabel(expiry?: JoinCreditsExpiry): string {
  if (!expiry || expiry.kind === 'never') return 'Never expires'
  return `Expires ${expiry.days} ${expiry.days === 1 ? 'day' : 'days'} after joining`
}

// A program's end date is a browser-local calendar day (ADR-123 Decision 6):
// from today up to and including today + MAX_END_DAYS.
export const MAX_END_DAYS = 365

// The same day of next month, clamped to the last day of next month when that
// day does not exist (31 Jan gives 28 or 29 Feb), never the month after.
export function defaultEndDate(now: Date): string {
  const y = now.getFullYear()
  const m = now.getMonth()
  const lastOfNext = new Date(y, m + 2, 0).getDate()
  return toLocalISODate(new Date(y, m + 1, Math.min(now.getDate(), lastOfNext)))
}

// The first and last allowed `YYYY-MM-DD` for a program created at `now`.
export function endDateRange(now: Date): { min: string; max: string } {
  const y = now.getFullYear()
  const m = now.getMonth()
  const d = now.getDate()
  return {
    min: toLocalISODate(new Date(y, m, d)),
    max: toLocalISODate(new Date(y, m, d + MAX_END_DAYS)),
  }
}

// A running program can be extended only while its scheduled end is still
// ahead of the browser clock (enx-api refuses a stored end that has passed).
export function canExtend(
  program: { ended_at: number | null; ends_at?: number | null },
  now: Date
): boolean {
  return (
    program.ended_at === null &&
    program.ends_at != null &&
    program.ends_at > now.getTime()
  )
}

// The new end (Unix ms) for a picked day: the last millisecond of a real day
// within the create range that ends after the current end, else null.
export function extendedEndMs(
  value: string,
  currentEndsAt: number,
  now: Date
): number | null {
  const ms = endOfDayMs(value, now)
  return ms !== null && ms > currentEndsAt ? ms : null
}

// The last millisecond (23:59:59.999, browser time zone) of a real, in-range
// `YYYY-MM-DD`, else null.
export function endOfDayMs(value: string, now: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const day = fromLocalISODate(value)
  if (toLocalISODate(day) !== value) return null
  const { min, max } = endDateRange(now)
  if (value < min || value > max) return null
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    23,
    59,
    59,
    999
  ).getTime()
}
