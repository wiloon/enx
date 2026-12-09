import type { BetaProgram } from '@/types'

// A beta program as the admin list returns it: the join credits a claim grants
// are fixed when the program is created (ADR-115).
// An older API omits it.
export type AdminBetaProgram = BetaProgram & { join_credits?: number }
