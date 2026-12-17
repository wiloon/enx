import { useSavePreference } from '@/hooks/useSavePreference'
import {
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
} from '@/lib/explanationLanguage'

// The "Always explain in …" control saves the language of the definition on
// screen as the explanation language preference.
export default function SaveExplanationLanguage({
  shown,
  saved,
  onSaved,
}: {
  shown: unknown
  saved?: string
  onSaved: (language: string | undefined) => void
}) {
  const save = useSavePreference('explanationLanguage', {
    onSaved: (next) => onSaved(next.explanationLanguage?.effective),
  })

  const offer = saveShownLanguageOffer(shown, saved)
  if (!offer) return null

  return (
    <>
      <button
        type="button"
        disabled={save.isPending}
        onClick={() => save.mutate(offer.language)}
        className="rounded-sm text-sm text-brand underline-offset-2 outline-none enabled:hover:underline enabled:active:text-brand/70 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
      >
        {offer.label}
      </button>
      {save.isError && (
        <span role="alert" className="text-sm text-destructive">
          {SAVE_FAILED_MESSAGE}
        </span>
      )}
    </>
  )
}
