import { useMutation, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '@/lib/apiResult'
import { PREFERENCES_KEY, reconcilePreference } from '@/lib/preferences'
import { apiService } from '@/services/api'
import type { PreferenceChanges, PreferencesData } from '@/types'

type EditableField =
  | 'explanationLanguage'
  | 'explanationLanguageSwitch'
  | 'aiWordFallback'
  | 'homeOnboardingChecklistDismissed'

export function useSavePreference<Field extends EditableField>(
  field: Field,
  options?: {
    onSaved?: (confirmed: PreferencesData) => void
    refetchOnError?: boolean
    subject?: string
  }
) {
  const client = useQueryClient()
  const queryKey = options?.subject
    ? [...PREFERENCES_KEY, options.subject]
    : PREFERENCES_KEY

  return useMutation({
    // TanStack Query queues writes to the same field in its mutation cache,
    // which outlives the component that submitted them.
    scope: { id: `${queryKey.join(':')}:${field}` },
    mutationKey: [...queryKey, field],
    mutationFn: async (value: NonNullable<PreferenceChanges[Field]>) => {
      const confirmed = unwrap(
        await apiService.updatePreferences({ [field]: value }),
        'Could not save the setting'
      )
      if (
        field === 'homeOnboardingChecklistDismissed' &&
        confirmed[field]?.effective !== value
      ) {
        throw new Error('Could not confirm checklist dismissal')
      }
      return confirmed
    },
    onSuccess: async (confirmed) => {
      await client.cancelQueries({ queryKey, exact: true })
      client.setQueryData<PreferencesData>(queryKey, (current) =>
        reconcilePreference(current, confirmed, field)
      )
      if (field === 'explanationLanguage') {
        void client.invalidateQueries({ queryKey: ['word-list'] })
      }
      options?.onSaved?.(confirmed)
    },
    onError: () => {
      if (options?.refetchOnError) {
        return client.invalidateQueries({ queryKey, exact: true })
      }
    },
  })
}
