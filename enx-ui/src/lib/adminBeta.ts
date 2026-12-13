import { parsePositiveWholeNumber } from '@/lib/wholeNumber'

// A program's join credits are a whole number in this range; enx-api's
// beta.MaxJoinCredits is the source of truth (ADR-115).
export const MIN_JOIN_CREDITS = 1
export const MAX_JOIN_CREDITS = 5000

// The amount typed in the create form when it is valid, else null.
export function parseJoinCredits(text: string): number | null {
  const n = parsePositiveWholeNumber(text)
  return n !== null && n <= MAX_JOIN_CREDITS ? n : null
}

// A program's end date is a browser-local calendar day (ADR-123 Decision 6):
// from today up to and including today + MAX_END_DAYS.
export const MAX_END_DAYS = 365

const pad = (n: number) => String(n).padStart(2, '0')

// A local date as the `YYYY-MM-DD` an <input type="date"> uses.
export function toDateInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// The same day of next month, clamped to the last day of next month when that
// day does not exist (31 Jan gives 28 or 29 Feb), never the month after.
export function defaultEndDate(now: Date): string {
  const y = now.getFullYear()
  const m = now.getMonth()
  const lastOfNext = new Date(y, m + 2, 0).getDate()
  return toDateInputValue(
    new Date(y, m + 1, Math.min(now.getDate(), lastOfNext))
  )
}

// The first and last allowed `YYYY-MM-DD` for a program created at `now`.
export function endDateRange(now: Date): { min: string; max: string } {
  const y = now.getFullYear()
  const m = now.getMonth()
  const d = now.getDate()
  return {
    min: toDateInputValue(new Date(y, m, d)),
    max: toDateInputValue(new Date(y, m, d + MAX_END_DAYS)),
  }
}

// The last millisecond (23:59:59.999, browser time zone) of a real, in-range
// `YYYY-MM-DD`, else null.
export function endOfDayMs(value: string, now: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  const day = new Date(y, m - 1, d)
  if (toDateInputValue(day) !== value) return null
  const { min, max } = endDateRange(now)
  if (value < min || value > max) return null
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
}
