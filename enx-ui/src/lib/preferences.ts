import type { PreferencesData } from '@/types/preferences'

export const PREFERENCES_KEY = ['preferences']

// A PUT response confirms its own field. Its other fields can predate
// successful writes that returned while it was in flight.
export function reconcilePreference(
  current: PreferencesData | undefined,
  confirmed: PreferencesData,
  field: keyof PreferencesData
): PreferencesData {
  return current ? { ...current, [field]: confirmed[field] } : confirmed
}
