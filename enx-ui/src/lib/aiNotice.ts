// The one-time "only this word is sent" notice of the AI word fallback
// (ADR-045 Decision 10, ADR-145). Whether it was seen is the server
// preference aiWordFallbackNoticeAck (ADR-044), shared with the extension's
// popover: seen in one place, not shown in the other.

import type {
  ApiResponse,
  PreferenceChanges,
  PreferencesData,
} from '@/types'

export interface AiNoticeDeps {
  getPreferences: () => Promise<ApiResponse<PreferencesData>>
  updatePreferences: (
    changes: PreferenceChanges
  ) => Promise<ApiResponse<PreferencesData>>
}

// A read that fails or throws counts as "not seen": showing the notice once
// more is better than not showing it.
export const shouldShowAiNotice = async (
  deps: Pick<AiNoticeDeps, 'getPreferences'>
): Promise<boolean> => {
  try {
    const result = await deps.getPreferences()
    return !(
      result.success && result.data?.aiWordFallbackNoticeAck?.effective === true
    )
  } catch {
    return true
  }
}

// A failed or throwing write is swallowed: the notice shows again next visit.
export const acknowledgeAiNotice = async (
  deps: Pick<AiNoticeDeps, 'updatePreferences'>
): Promise<void> => {
  try {
    await deps.updatePreferences({ aiWordFallbackNoticeAck: true })
  } catch {
    // Nothing to undo; the result the user asked for is already shown.
  }
}
