import { useCallback, useEffect, useState } from 'react'
import {
  fetchPreferences,
  readCachedPreferences,
  updatePreferences,
  type PreferenceView,
} from '@/lib/serverPreferences'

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
  const [state, setState] = useState<BooleanPreferenceState>({
    status: 'loading',
  })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    fetchPreferences().then(async result => {
      if (!alive) return
      if (result.ok) {
        setState({ status: 'ready', view: result.data[key] ?? null })
      } else if (result.reason === 'signed-out') {
        setState({ status: 'signed-out' })
      } else {
        const cached = await readCachedPreferences()
        if (alive) {
          setState({ status: 'unavailable', cached: cached?.[key] ?? null })
        }
      }
    })
    return () => {
      alive = false
    }
  }, [key])

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      setSaving(true)
      setSaveError(null)
      const result = await updatePreferences({ [key]: enabled })
      if (result.ok) {
        setState({ status: 'ready', view: result.data[key] ?? null })
      } else {
        setSaveError(result.error)
      }
      setSaving(false)
    },
    [key]
  )

  return { state, saving, saveError, setEnabled }
}
