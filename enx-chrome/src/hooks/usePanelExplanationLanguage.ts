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
import { watchPageReturn } from '@/lib/pageReturn'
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
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false)
  const recoveryInFlight = useRef<{
    gen: number
    promise: Promise<RecoveryOutcome>
  } | null>(null)
  const resetReturnRef = useRef(() => {})

  const handleInvalidated = useCallback(() => {
    recoveryInFlight.current = null
    resetReturnRef.current()
    setLookupLoadFailed(false)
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

  const loadFailed =
    lookupLoadFailed && effective === undefined && state.read !== 'signed-out'

  const stateRef = useRef(state)
  const effectiveRef = useRef(effective)
  useEffect(() => {
    stateRef.current = state
    effectiveRef.current = effective
  }, [state, effective])

  const recover = useCallback((): Promise<RecoveryOutcome> => {
    const gen = accountGenRef.current
    const existing = recoveryInFlight.current
    if (existing && existing.gen === gen) return existing.promise

    const promise: Promise<RecoveryOutcome> = (async (): Promise<RecoveryOutcome> => {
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
    const pageReturn = watchPageReturn(() => {
      if (effectiveRef.current !== undefined) return
      if (stateRef.current.read === 'loading') return
      void recover().then(outcome => {
        if (outcome.status === 'resolved' || outcome.status === 'signed-out') {
          setLookupLoadFailed(false)
        }
      })
    })
    resetReturnRef.current = pageReturn.reset
    return () => {
      resetReturnRef.current = () => {}
      pageReturn.stop()
    }
  }, [recover])

  const resolveForLookup = useCallback(async (): Promise<
    ExplanationLanguage | undefined
  > => {
    if (stateRef.current.read === 'loading') return undefined
    const outcome = await recover()
    if (outcome.status === 'resolved') {
      setLookupLoadFailed(false)
      return outcome.language
    }
    if (outcome.status === 'signed-out') {
      setLookupLoadFailed(false)
      return undefined
    }
    setLookupLoadFailed(true)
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
