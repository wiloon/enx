import { useMutation, useQueryClient } from '@tanstack/react-query'
import { unwrap } from '@/lib/apiResult'
import { PREFERENCES_KEY, reconcilePreference } from '@/lib/preferences'
import { apiService } from '@/services/api'
import type { PreferenceChanges, PreferencesData } from '@/types/preferences'

type EditableField =
  'explanationLanguage' | 'explanationLanguageSwitch' | 'aiWordFallback'

export function useSavePreference<Field extends EditableField>(
  field: Field,
  options?: {
    onSaved?: (confirmed: PreferencesData) => void
    refetchOnError?: boolean
  }
) {
  const client = useQueryClient()

  return useMutation({
    // TanStack Query queues writes to the same field in its mutation cache,
    // which outlives the component that submitted them.
    scope: { id: `preferences:${field}` },
    mutationFn: async (value: NonNullable<PreferenceChanges[Field]>) =>
      unwrap(
        await apiService.updatePreferences({ [field]: value }),
        'Could not save the setting'
      ),
    onSuccess: async (confirmed) => {
      await client.cancelQueries({ queryKey: PREFERENCES_KEY })
      client.setQueryData<PreferencesData>(PREFERENCES_KEY, (current) =>
        reconcilePreference(current, confirmed, field)
      )
      if (field === 'explanationLanguage') {
        void client.invalidateQueries({ queryKey: ['word-list'] })
      }
      options?.onSaved?.(confirmed)
    },
    onError: () => {
      if (options?.refetchOnError) {
        return client.invalidateQueries({ queryKey: PREFERENCES_KEY })
      }
    },
  })
}
