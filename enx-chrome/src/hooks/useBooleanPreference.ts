import { useOptionsPreferences } from '@/options/useOptionsPreferences'
import type { PreferenceView } from '@/lib/serverPreferences'

export type BooleanPreferenceState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  // The server could not be reached. `cached` is the last value it gave this
  // device (display only), or null when there is none.
  | { status: 'unavailable'; cached: PreferenceView | null }
  // `view` is null when the server doesn't know the key (an older one).
  | { status: 'ready'; view: PreferenceView | null }

// One on/off setting stored in the account (ADR-044). The server holds the
// truth: this loads it, and after a save shows what the server answers rather
// than what was asked for.
export const useBooleanPreference = (
  key: 'aiWordFallback' | 'sentenceSpanPairs'
) => {
  const { state: { read, preferences }, saves, save } = useOptionsPreferences()
  const view = preferences?.[key] ?? null
  const state: BooleanPreferenceState = read === 'ready'
    ? { status: read, view }
    : read === 'unavailable'
      ? { status: read, cached: view }
      : { status: read }
  const status = saves[key]
  return {
    state,
    saving: !!status && 'pending' in status,
    saveError: status && 'error' in status ? status.error : null,
    setEnabled: (enabled: boolean) => save(key, { [key]: enabled }),
  }
}
