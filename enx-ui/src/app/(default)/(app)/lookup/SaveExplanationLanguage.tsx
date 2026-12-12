import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { unwrap } from '@/lib/apiResult'
import {
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
} from '@/lib/explanationLanguage'
import type { PreferencesData } from '@/types'

const PREFERENCES_KEY = ['preferences']
// A key of its own: the cached ['preferences'] entry may be minutes old, and
// another surface may have changed the preference since (ADR-044 Decision 5).
const FRESH_READ_KEY = ['lookup-preference']

// The "Always explain in …" control (ADR-129 Decision 3): saves the language
// of the definition on screen as the explanation language preference. It reads
// the preference afresh once a definition has been shown, never before the
// first lookup (ADR-103 Decision 1), and renders nothing until that read
// returns a recognized value.
export default function SaveExplanationLanguage({
  shown,
  definitionShown,
}: {
  // The language of the rendered definition.
  shown: unknown
  // A definition is on screen now.
  definitionShown: boolean
}) {
  const queryClient = useQueryClient()
  // Once the first definition has appeared the read stays on.
  const [armed, setArmed] = useState(false)
  if (definitionShown && !armed) setArmed(true)

  const { data } = useQuery({
    queryKey: FRESH_READ_KEY,
    queryFn: async () =>
      unwrap(await apiService.getPreferences(), 'Failed to load settings'),
    enabled: armed,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })

  const save = useMutation({
    mutationFn: async (language: string) =>
      unwrap(
        await apiService.updatePreferences({ explanationLanguage: language }),
        'Could not save the setting'
      ),
    onSuccess: (next: PreferencesData) => {
      queryClient.setQueryData(PREFERENCES_KEY, next)
      queryClient.setQueryData(FRESH_READ_KEY, next)
      // The word list's definitions are in this language.
      void queryClient.invalidateQueries({ queryKey: ['word-list'] })
    },
  })

  const offer = definitionShown
    ? saveShownLanguageOffer(shown, data?.explanationLanguage?.effective)
    : null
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
