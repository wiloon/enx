import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { unwrap } from '@/lib/apiResult'
import {
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
} from '@/lib/explanationLanguage'
import type { PreferencesData } from '@/types'

const PREFERENCES_KEY = ['preferences']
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
  const queryClient = useQueryClient()

  const save = useMutation({
    mutationFn: async (language: string) =>
      unwrap(
        await apiService.updatePreferences({ explanationLanguage: language }),
        'Could not save the setting'
      ),
    onSuccess: (next: PreferencesData) => {
      queryClient.setQueryData(PREFERENCES_KEY, next)
      onSaved(next.explanationLanguage?.effective)
      // The word list's definitions are in this language.
      void queryClient.invalidateQueries({ queryKey: ['word-list'] })
    },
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
