import type { AdminBetaMembership, MeData } from '@/types'

// One entry of `GET /api/me`'s `betaMemberships` (ADR-123 Decision 7). An
// active membership has a null `endedAt` and `endReason`; `programEndsAt` is
// null for a legacy program with no scheduled end.
export interface BetaMembership extends Pick<
  AdminBetaMembership,
  'program' | 'startedAt' | 'endedAt'
> {
  endReason: 'program_ended' | 'removed' | null
  programEndsAt: string | null
}

// The account as `GET /api/me` returns it: `betaMemberships` lists every
// membership, ended ones included, in the API's order. An older API omits it.
export type MeWithBeta = MeData & { betaMemberships?: BetaMembership[] }
