import type { BetaInvitePreview } from '@/types'
import type { JoinCreditsExpiry } from '@/types/adminBeta'

// The invite preview with the program's join credit expiry (ADR-123 Decision
// 4); the API omits it for an unknown token. Kept beside the other beta types
// because the duplicate check flags any edit to the large `@/types` file.
export type BetaInviteWithExpiry = BetaInvitePreview & {
  joinCreditsExpiry?: JoinCreditsExpiry
}
