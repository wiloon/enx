import { useCallback, useEffect, useState } from 'react'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import { useCurrentExplanationLanguage } from '@/hooks/useCurrentExplanationLanguage'
import { useExplanationLanguage } from '@/hooks/useExplanationLanguage'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import { explanationLanguageSwitchEnabled, showsThisPageOnlyNote } from '@/lib/explanationLanguage'
import { fetchPreferences, PREFERENCES_CACHE_KEY, type PreferencesResult } from '@/lib/serverPreferences'

// The saved preference, live: the hook reads it once, and the cache it reads
// is rewritten whenever a save or a re-read lands, in any extension page.
const usePanelLanguagePreferences = (tabId: number | undefined) => {
  const read = useCallback(async (): Promise<PreferencesResult> => {
    if (tabId !== undefined) {
      const result = await chrome.tabs.sendMessage(tabId, {
        action: 'refreshExplanationLanguagePreferences',
      }).catch(() => undefined) as PreferencesResult | undefined
      if (typeof result?.ok === 'boolean') return result
    }
    return fetchPreferences()
  }, [tabId])
  const { state } = useExplanationLanguage(read)
  const [saved, setSaved] = useState<ExplanationLanguage | undefined>()
  useEffect(() => {
    const listener = (
      changes: { [key: string]: chrome.storage.StorageChange },
      area: string
    ) => {
      const next = changes[PREFERENCES_CACHE_KEY]?.newValue as
        | { explanationLanguage?: { effective?: unknown } }
        | undefined
      if (area !== 'local' || !next) return
      setSaved(asExplanationLanguage(next.explanationLanguage?.effective))
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])
  return {
    preference: saved ?? asExplanationLanguage(state.preferences?.explanationLanguage?.effective),
    enabled: explanationLanguageSwitchEnabled(state.read === 'ready' ? state.preferences : null),
  }
}

// The panel's top switch for the tab's current explanation language, with the
// note that it applies to this page only. One unit, so the switch and the
// note can be hidden together (ADR-148). Saves nothing (ADR-146 Decision 3).
export default function CurrentExplanationLanguage({
  tabId,
}: {
  tabId: number | undefined
}) {
  const { current, choose, switchEnabled } = useCurrentExplanationLanguage(tabId)
  const { preference, enabled } = usePanelLanguagePreferences(tabId)
  if (!(switchEnabled ?? enabled)) return null
  const shown = current ?? preference ?? null

  return (
    <div className="mx-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border py-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <span className="font-medium text-foreground">Explanation language</span>
        <ExplanationLanguageSwitch shown={shown} onChoose={choose} />
      </div>
      {showsThisPageOnlyNote(current, preference) && (
        <span data-testid="sidepanel-language-note">
          Applies to this page only
        </span>
      )}
    </div>
  )
}
