import { useEffect, useState } from 'react'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import { useCurrentExplanationLanguage } from '@/hooks/useCurrentExplanationLanguage'
import { useExplanationLanguage } from '@/hooks/useExplanationLanguage'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import { showsThisPageOnlyNote } from '@/lib/explanationLanguage'
import { PREFERENCES_CACHE_KEY } from '@/lib/serverPreferences'

// The saved preference, live: the hook reads it once, and the cache it reads
// is rewritten whenever a save or a re-read lands, in any extension page.
const usePreferredLanguage = (): ExplanationLanguage | undefined => {
  const { state } = useExplanationLanguage()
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
  const read = state.preferences?.explanationLanguage?.effective
  return saved ?? asExplanationLanguage(read)
}

// The panel's top switch for the tab's current explanation language, with the
// note that it applies to this page only. One unit, so the switch and the
// note can be hidden together (ADR-148). Saves nothing (ADR-146 Decision 3).
export default function CurrentExplanationLanguage({
  tabId,
}: {
  tabId: number | undefined
}) {
  const { current, choose } = useCurrentExplanationLanguage(tabId)
  const preference = usePreferredLanguage()
  const shown = current ?? preference ?? null

  return (
    <div className="flex min-h-8 items-center justify-end gap-2 px-4 pt-2 text-xs text-muted-foreground">
      {showsThisPageOnlyNote(current, preference) && (
        <span data-testid="sidepanel-language-note" className="mr-auto">
          Applies to this page only
        </span>
      )}
      <ExplanationLanguageSwitch shown={shown} onChoose={choose} />
    </div>
  )
}
