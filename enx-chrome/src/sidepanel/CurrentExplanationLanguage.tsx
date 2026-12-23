import { useCallback, useEffect, useState } from 'react'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import { useCurrentExplanationLanguage } from '@/hooks/useCurrentExplanationLanguage'
import { useExplanationLanguage } from '@/hooks/useExplanationLanguage'
import {
  asExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import { explanationLanguageSwitchEnabled, showsThisPageOnlyNote, saveShownLanguageOffer, SAVE_FAILED_MESSAGE } from '@/lib/explanationLanguage'
import { fetchPreferences, type PreferencesResult } from '@/lib/serverPreferences'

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
  return useExplanationLanguage(read)
}

// The panel's top switch for the tab's current explanation language, with the
// note that it applies to this page only. One unit, so the switch and the
// note can be hidden together (ADR-148). Explicit saves follow ADR-165.
export default function CurrentExplanationLanguage({
  tabId,
}: {
  tabId: number | undefined
}) {
  const { current, choose, switchEnabled } = useCurrentExplanationLanguage(tabId)
  const { state, choose: save } = usePanelLanguagePreferences(tabId)
  const preference = asExplanationLanguage(state.preferences?.explanationLanguage?.effective)
  const enabled = explanationLanguageSwitchEnabled(state.read === 'ready' ? state.preferences : null)
  const offer = current && saveShownLanguageOffer(state, current)
  const [updated, setUpdated] = useState(false)
  useEffect(() => {
    if (!updated) return
    const timer = setTimeout(() => setUpdated(false), 3000)
    return () => clearTimeout(timer)
  }, [updated])
  if (!(switchEnabled ?? enabled)) return null
  const shown = current ?? preference ?? null

  return (
    <div className="mx-4 flex flex-col items-start gap-1 border-b border-border py-2 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <span className="font-medium text-foreground">Explanations</span>
        <ExplanationLanguageSwitch shown={shown} onChoose={choose} />
      </div>
      {showsThisPageOnlyNote(current, preference) && (
        <span data-testid="sidepanel-language-note">
          <span>This page only</span>
          {offer && (
            <>
              {' · '}
              <button
                type="button"
                disabled={offer.disabled}
                onClick={async () => {
                  setUpdated(false)
                  if (await save(offer.language)) setUpdated(true)
                }}
                className="rounded-sm text-brand underline-offset-2 enabled:hover:underline enabled:active:text-brand/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-default disabled:opacity-60"
              >
                Set as default
              </button>
            </>
          )}
        </span>
      )}
      {state.saveFailed && <span role="alert" className="text-destructive">{SAVE_FAILED_MESSAGE}</span>}
      <span role="status" className={updated ? 'text-success' : 'sr-only'}>
        {updated ? 'Default language updated' : ''}
      </span>
    </div>
  )
}
