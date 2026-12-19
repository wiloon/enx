import type { BetaProgram } from '@/types'

// How long a member's join credits last (ADR-123 Decision 4): never, or a
// number of days after the member joins, independent of the program's end.
export type JoinCreditsExpiry =
  { kind: 'never' } | { kind: 'days'; days: number }

// A beta program as the admin list returns it: the join credits a claim grants
// are fixed when the program is created (ADR-115).
// An older API omits it.
// `ends_at` is the scheduled end (Unix ms); null on programs from before it
// existed (ADR-123). A missing `join_credits_expiry` reads as never.
export type AdminBetaProgram = BetaProgram & {
  archived_at?: number | null
  join_credits?: number
  ends_at?: number | null
  join_credits_expiry?: JoinCreditsExpiry
}
