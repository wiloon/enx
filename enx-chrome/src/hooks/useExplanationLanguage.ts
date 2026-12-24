import { useEffect, useRef, useState } from 'react'
import {
  afterRead,
  afterSave,
  explanationLanguageControl,
  explanationLanguageSwitchControl,
  openingState,
  saveStarted,
  type ExplanationLanguageChange,
} from '@/lib/explanationLanguage'
import {
  fetchPreferences,
  watchCachedPreferences,
  readCachedPreferences,
  updatePreferences,
  type PreferencesResult,
} from '@/lib/serverPreferences'

// Shows the cached value at once, then reads the server's, so a change made
// on the website shows the next time (ADR-044 Decision 5).
export const useExplanationLanguage = (
  read: () => Promise<PreferencesResult> = fetchPreferences,
  enabled = true
) => {
  const [state, setState] = useState(() => openingState(null))
  const saveInFlight = useRef(false)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const load = async () => {
      const cached = await readCachedPreferences()
      if (!alive) return
      setState(openingState(cached))
      const result = await read()
      if (alive) setState(current => afterRead(current, result))
    }
    const stopWatching = watchCachedPreferences(preferences => {
      setState(current =>
        current.read === 'unavailable' && preferences
          ? afterRead(current, { ok: true, data: preferences })
          : { ...current, preferences }
      )
    })
    void load()
    return () => {
      alive = false
      stopWatching()
    }
  }, [read, enabled])

  const control = explanationLanguageControl(state)
  const switchControl = explanationLanguageSwitchControl(state)

  const save = async (change: ExplanationLanguageChange): Promise<boolean> => {
    // Guard calls that arrive before React commits the disabled controls.
    if (saveInFlight.current) return false
    saveInFlight.current = true
    setState(current => saveStarted(current, change))
    try {
      const result = await updatePreferences(change)
      setState(current => afterSave(current, result))
      return result.ok
    } finally {
      saveInFlight.current = false
    }
  }

  const choose = async (value: string): Promise<boolean> => {
    if (!control || control.disabled || control.selected === value) return false
    return save({ explanationLanguage: value })
  }

  const chooseSwitch = async (checked: boolean): Promise<boolean> => {
    if (!switchControl || switchControl.disabled || switchControl.checked === checked) {
      return false
    }
    return save({ explanationLanguageSwitch: checked })
  }

  return { state, control, choose, switchControl, chooseSwitch }
}
