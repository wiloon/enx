import { useCallback, useEffect, useRef, useState } from 'react'
import { useCurrentExplanationLanguage } from './useCurrentExplanationLanguage'
import { useExplanationLanguage } from './useExplanationLanguage'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import {
  explanationLanguageSwitchEnabled,
  panelExplanationLanguage,
} from '@/lib/explanationLanguage'
import {
  fetchPreferences,
  type PreferencesResult,
} from '@/lib/serverPreferences'

type RecoveryOutcome =
  | { status: 'resolved'; language: ExplanationLanguage }
  | { status: 'signed-out' }
  | { status: 'unavailable' }

// The saved preference, live: the hook reads it once, and the cache it reads
// is rewritten whenever a save or a re-read lands, in any extension page.
const usePanelLanguagePreferences = (
  tabId: number | undefined,
  onInvalidated?: () => void
) => {
  const read = useCallback(async (): Promise<PreferencesResult> => {
    if (tabId !== undefined) {
      const result = (await chrome.tabs
        .sendMessage(tabId, {
          action: 'refreshExplanationLanguagePreferences',
        })
        .catch(() => undefined)) as PreferencesResult | undefined
      if (typeof result?.ok === 'boolean') return result
    }
    return fetchPreferences()
  }, [tabId])
  return useExplanationLanguage(read, true, onInvalidated)
}

export const usePanelExplanationLanguage = (tabId: number | undefined) => {
  const { current, choose, switchEnabled, initialized, refresh: refreshTab } =
    useCurrentExplanationLanguage(tabId)
  const [loadFailed, setLoadFailed] = useState(false)
  const recoveryInFlight = useRef<{
    gen: number
    promise: Promise<RecoveryOutcome>
  } | null>(null)
  const lastReturnSignal = useRef<'focus' | 'visible' | undefined>(undefined)

  const handleInvalidated = useCallback(() => {
    recoveryInFlight.current = null
    lastReturnSignal.current = undefined
    setLoadFailed(false)
  }, [])

  const {
    state,
    choose: save,
    reload: reloadPreferences,
    accountGenRef,
  } = usePanelLanguagePreferences(tabId, handleInvalidated)

  const { preference, enabled, shown, effective } = panelExplanationLanguage(
    state,
    { current, switchEnabled, initialized }
  )

  const stateRef = useRef(state)
  stateRef.current = state
  const effectiveRef = useRef(effective)
  effectiveRef.current = effective

  useEffect(() => {
    if (effective !== undefined || state.read === 'signed-out') {
      setLoadFailed(false)
    }
  }, [effective, state.read])

  const recover = useCallback((): Promise<RecoveryOutcome> => {
    const gen = accountGenRef.current
    const existing = recoveryInFlight.current
    if (existing && existing.gen === gen) return existing.promise

    const promise: Promise<RecoveryOutcome> = (async () => {
      const { stale, result } = await reloadPreferences()
      if (stale || gen !== accountGenRef.current) {
        return { status: 'unavailable' }
      }
      if (!result.ok) {
        return result.reason === 'signed-out'
          ? { status: 'signed-out' }
          : { status: 'unavailable' }
      }
      const prefLang = asExplanationLanguage(
        result.data.explanationLanguage?.effective
      )
      if (!explanationLanguageSwitchEnabled(result.data)) {
        return prefLang
          ? { status: 'resolved', language: prefLang }
          : { status: 'unavailable' }
      }
      const tab = await refreshTab()
      if (gen !== accountGenRef.current) {
        return { status: 'unavailable' }
      }
      const tabAllowsSwitch = tab.switchEnabled !== false
      const resolved = (tabAllowsSwitch ? tab.current : undefined) ?? prefLang
      return resolved
        ? { status: 'resolved', language: resolved }
        : { status: 'unavailable' }
    })().finally(() => {
      if (recoveryInFlight.current?.promise === promise) {
        recoveryInFlight.current = null
      }
    })

    recoveryInFlight.current = { gen, promise }
    return promise
  }, [reloadPreferences, refreshTab, accountGenRef])

  useEffect(() => {
    const left = () => {
      lastReturnSignal.current = undefined
    }
    const returned = (signal: 'focus' | 'visible') => {
      if (lastReturnSignal.current && lastReturnSignal.current !== signal) {
        lastReturnSignal.current = undefined
        return
      }
      lastReturnSignal.current =
        signal === 'visible' && !document.hasFocus() ? undefined : signal
      if (effectiveRef.current !== undefined) return
      if (stateRef.current.read === 'loading') return
      void recover()
    }
    const onFocus = () => returned('focus')
    const onVisibility = () =>
      document.visibilityState === 'visible' ? returned('visible') : left()
    window.addEventListener('blur', left)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', left)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [recover])

  const resolveForLookup = useCallback(async (): Promise<
    ExplanationLanguage | undefined
  > => {
    if (stateRef.current.read === 'loading') return undefined
    const outcome = await recover()
    if (outcome.status === 'resolved') {
      setLoadFailed(false)
      return outcome.language
    }
    if (outcome.status === 'signed-out') {
      setLoadFailed(false)
      return undefined
    }
    setLoadFailed(true)
    return undefined
  }, [recover])

  return {
    current,
    choose,
    state,
    save,
    preference,
    enabled,
    shown,
    effective,
    loadFailed,
    resolveForLookup,
  }
}
