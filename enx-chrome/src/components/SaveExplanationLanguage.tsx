import type { useExplanationLanguage } from '@/hooks/useExplanationLanguage'
import {
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
} from '@/lib/explanationLanguage'

// The word popover's "Always explain in …" control (ADR-129 Decision 3):
// saves the language on screen as the explanation language preference, the
// same one the Options dropdown sets. Renders nothing unless the saved
// preference differs from what is shown.
export default function SaveExplanationLanguage({
  shown,
  editor: { state, choose },
}: {
  // The language of the definition on screen; null while none shows.
  shown: string | null
  editor: ReturnType<typeof useExplanationLanguage>
}) {
  const offer = saveShownLanguageOffer(state, shown)
  if (!offer) return null

  return (
    <div
      data-testid="word-popover-save-language"
      className="-mt-1 mb-2 flex shrink-0 flex-wrap items-center gap-x-2 text-xs"
    >
      <button
        type="button"
        disabled={offer.disabled}
        onClick={() => void choose(offer.language)}
        className="rounded-sm text-brand underline-offset-2 enabled:hover:underline enabled:active:text-brand/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-default disabled:opacity-60"
      >
        {offer.label}
      </button>
      {state.saveFailed && (
        <span role="alert" className="text-destructive">
          {SAVE_FAILED_MESSAGE}
        </span>
      )}
    </div>
  )
}
