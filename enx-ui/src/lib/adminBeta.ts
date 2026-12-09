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
