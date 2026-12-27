import { useEffect, useState } from 'react'
import ExplanationLanguageSwitch from '@/components/ExplanationLanguageSwitch'
import type { usePanelExplanationLanguage } from '@/hooks/usePanelExplanationLanguage'
import {
  LOAD_FAILED_MESSAGE,
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
  showsThisPageOnlyNote,
} from '@/lib/explanationLanguage'

// max-content basis sends the whole slot to the next line once it no longer
// fits beside the switch. min(100%, max-content) then lets that line shrink
// to the row so the words wrap inside it instead of overflowing.
const languageSlot =
  'grid grow basis-[max-content] gap-y-1 min-w-[min(100%,max-content)]'

const saveActionClass =
  'rounded-sm text-brand underline-offset-2 enabled:hover:underline enabled:active:text-brand/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-default disabled:opacity-60'

// The panel's top switch for the tab's current explanation language. The
// page-only note and "Default language updated" share one slot: beside the
// switch when the row has room, otherwise on the next line. A newer page
// choice keeps the note, and the confirmation is shown under it. Explicit
// saves follow ADR-165.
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

  const showNote = enabled && showsThisPageOnlyNote(current, preference)
  // The worker publishes the saved preference before it replies. Holding the
  // slot until that reply keeps this status node mounted, so the success text
  // is a change inside it rather than the text of a new live region.
  const savePending = state.saving?.explanationLanguage !== undefined
  const reserveSlot = showNote || updated || savePending
  const saveNote = async () => {
    if (!offer) return
    setUpdated(false)
    if (await save(offer.language)) setUpdated(true)
  }

  return (
    <div className="mx-4 flex flex-col items-start gap-1 border-b border-border py-2 text-xs text-muted-foreground">
      <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-medium text-foreground">Explanations</span>
          {enabled && (
            <ExplanationLanguageSwitch shown={shown ?? null} onChoose={choose} />
          )}
        </div>
        {enabled && reserveSlot && (
          <span className={languageSlot}>
            {/* Keeps the confirmation as wide as the note, so the shorter
                status stays in the note's inline or wrapped slot. */}
            <span key="language-slot-size" className="invisible col-start-1 row-start-1" aria-hidden="true">
              This page only · Set as default
            </span>
            {showNote && (
              <span key="language-note" data-testid="sidepanel-language-note" className="col-start-1 row-start-1">
                <span>This page only</span>
                {offer && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      disabled={offer.disabled}
                      onClick={() => void saveNote()}
                      className={saveActionClass}
                    >
                      Set as default
                    </button>
                  </>
                )}
              </span>
            )}
            <span
              key="language-status"
              role="status"
              className={
                updated
                  ? showNote
                    ? 'col-start-1 row-start-2 text-success'
                    : 'col-start-1 row-start-1 text-success'
                  : 'sr-only'
              }
            >
              {updated ? 'Default language updated' : ''}
            </span>
          </span>
        )}
        {enabled && !reserveSlot && (
          <span role="status" className="sr-only" />
        )}
      </div>
      {loadFailed && (
        <span role="alert" className="text-destructive">
          {LOAD_FAILED_MESSAGE}
        </span>
      )}
      {enabled && state.saveFailed && (
        <span role="alert" className="text-destructive">{SAVE_FAILED_MESSAGE}</span>
      )}
    </div>
  )
}
