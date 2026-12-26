import { useEffect, useState } from 'react'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import type { usePanelExplanationLanguage } from '@/hooks/usePanelExplanationLanguage'
import {
  LOAD_FAILED_MESSAGE,
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
  showsThisPageOnlyNote,
} from '@/lib/explanationLanguage'

// The panel's top switch for the tab's current explanation language, with the
// note that it applies to this page only. Explicit saves follow ADR-165.
export default function CurrentExplanationLanguage({ language }: {
  language: ReturnType<typeof usePanelExplanationLanguage>
}) {
  const { current, choose, state, save, preference, enabled, shown, loadFailed } = language
  const offer = current && saveShownLanguageOffer(state, current)
  const [updated, setUpdated] = useState(false)
  useEffect(() => {
    if (!updated) return
    const timer = setTimeout(() => setUpdated(false), 3000)
    return () => clearTimeout(timer)
  }, [updated])
  if (!enabled && !loadFailed) return null

  return (
    <div className="mx-4 flex flex-col items-start gap-1 border-b border-border py-2 text-xs text-muted-foreground">
      {enabled ? (
        <div className="flex items-center gap-2">
          <span className="font-medium text-foreground">Explanations</span>
          <ExplanationLanguageSwitch shown={shown ?? null} onChoose={choose} />
        </div>
      ) : (
        <span className="font-medium text-foreground">Explanations</span>
      )}
      {loadFailed && (
        <span role="alert" className="text-destructive">
          {LOAD_FAILED_MESSAGE}
        </span>
      )}
      {enabled && showsThisPageOnlyNote(current, preference) && (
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
      {enabled && state.saveFailed && (
        <span role="alert" className="text-destructive">{SAVE_FAILED_MESSAGE}</span>
      )}
      {enabled && (
        <span role="status" className={updated ? 'text-success' : 'sr-only'}>
          {updated ? 'Default language updated' : ''}
        </span>
      )}
    </div>
  )
}
