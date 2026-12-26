import { useCallback, useEffect, useRef, useState } from 'react'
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
  enabled = true,
  onInvalidated?: () => void
) => {
  const [state, setState] = useState(() => openingState(null))
  const saveInFlight = useRef(false)
  const aliveRef = useRef(true)
  const accountGenRef = useRef(0)
  const readSeqRef = useRef(0)
  const onInvalidatedRef = useRef(onInvalidated)
  useEffect(() => {
    onInvalidatedRef.current = onInvalidated
  }, [onInvalidated])

  const applyReadResult = useCallback((result: PreferencesResult) => {
    setState(current =>
      !result.ok && result.reason === 'signed-out'
        ? { ...openingState(null), read: 'signed-out' }
        : afterRead(current, result)
    )
  }, [])

  useEffect(() => {
    if (!enabled) return
    aliveRef.current = true
    const load = async () => {
      const gen = accountGenRef.current
      const seq = ++readSeqRef.current
      const cached = await readCachedPreferences(
        () => aliveRef.current && gen === accountGenRef.current
      )
      if (!aliveRef.current || gen !== accountGenRef.current || seq !== readSeqRef.current) {
        return
      }
      setState(openingState(cached))
      const result = await read()
      if (!aliveRef.current || gen !== accountGenRef.current || seq !== readSeqRef.current) {
        return
      }
      applyReadResult(result)
    }
    const stopWatching = watchCachedPreferences(
      preferences => {
        setState(current => {
          if (!preferences) {
            return current.read === 'signed-out'
              ? { ...current, preferences: null }
              : { ...current, read: 'unavailable', preferences: null }
          }
          return current.read === 'unavailable'
            ? afterRead(current, { ok: true, data: preferences })
            : { ...current, preferences }
        })
      },
      () => {
        accountGenRef.current++
        setState({ ...openingState(null), read: 'unavailable' })
        onInvalidatedRef.current?.()
      }
    )
    void load()
    return () => {
      aliveRef.current = false
      stopWatching()
    }
  }, [read, enabled, applyReadResult])

  const reload = useCallback(async () => {
    const gen = accountGenRef.current
    const seq = ++readSeqRef.current
    const result = await read()
    if (!aliveRef.current || gen !== accountGenRef.current || seq !== readSeqRef.current) {
      return { stale: true as const, result }
    }
    applyReadResult(result)
    return { stale: false as const, result }
  }, [read, applyReadResult])

  const control = explanationLanguageControl(state)
  const switchControl = explanationLanguageSwitchControl(state)

  const save = async (change: ExplanationLanguageChange): Promise<boolean> => {
    // Guard calls that arrive before React commits the disabled controls.
    if (saveInFlight.current) return false
    saveInFlight.current = true
    const gen = accountGenRef.current
    setState(current => saveStarted(current, change))
    try {
      const result = await updatePreferences(change)
      if (aliveRef.current && gen === accountGenRef.current) {
        setState(current => afterSave(current, result))
      }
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

  return { state, control, choose, switchControl, chooseSwitch, reload, accountGenRef }
}
