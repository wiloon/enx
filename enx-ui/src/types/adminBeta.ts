import type { BetaProgram } from '@/types'

// A beta program as the admin list returns it: the join credits a claim grants
// are fixed when the program is created (ADR-115).
// An older API omits it.
// `ends_at` is the scheduled end (Unix ms); null on programs from before it
// existed (ADR-123).
export type AdminBetaProgram = BetaProgram & {
  join_credits?: number
  ends_at?: number | null
}
