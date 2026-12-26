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
  | { status: 'stale' }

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
  const {
    current,
    choose,
    switchEnabled,
    initialized,
    refresh: refreshTab,
    reset: resetTab,
  } = useCurrentExplanationLanguage(tabId)
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false)
  // True while a recovery tab read is in flight, so the previous snapshot
  // cannot resolve a language or show the switch.
  const [tabPending, setTabPending] = useState(false)
  const recoveryInFlight = useRef<{
    gen: number
    promise: Promise<RecoveryOutcome>
  } | null>(null)
  const resetReturnRef = useRef(() => {})
  // Set on account loss. The replacement account's confirmed preferences
  // refresh the tab, including when they arrive as a cache publication.
  const tabNeedsRefresh = useRef(false)

  const handleInvalidated = useCallback(() => {
    recoveryInFlight.current = null
    resetReturnRef.current()
    setLookupLoadFailed(false)
    setTabPending(false)
    tabNeedsRefresh.current = true
    resetTab()
  }, [resetTab])

  const {
    state,
    choose: save,
    reload: reloadPreferences,
    accountGenRef,
  } = usePanelLanguagePreferences(tabId, handleInvalidated)

  const { preference, enabled, shown, effective } = panelExplanationLanguage(
    state,
    { current, switchEnabled, initialized },
    tabPending
  )

  const confirmedLanguage =
    (state.read === 'ready' && state.preferences !== null) || state.read === 'signed-out'
  // A confirmed language or signed-out read retires a previous click failure,
  // including when the confirmation arrives as a cache publication.
  if (confirmedLanguage && lookupLoadFailed) setLookupLoadFailed(false)

  const loadFailed =
    lookupLoadFailed && effective === undefined && state.read !== 'signed-out'

  const stateRef = useRef(state)
  const effectiveRef = useRef(effective)
  useEffect(() => {
    stateRef.current = state
    effectiveRef.current = effective
  }, [state, effective])

  useEffect(() => {
    if (!tabNeedsRefresh.current) return
    if (recoveryInFlight.current) return
    if (state.read !== 'ready' || state.preferences === null) return
    tabNeedsRefresh.current = false
    void refreshTab()
  }, [state, refreshTab])

  const recover = useCallback((): Promise<RecoveryOutcome> => {
    const gen = accountGenRef.current
    const existing = recoveryInFlight.current
    if (existing && existing.gen === gen) return existing.promise

    const promise: Promise<RecoveryOutcome> = (async (): Promise<RecoveryOutcome> => {
      let releasePending = false
      try {
        const { stale, result } = await reloadPreferences()
        if (stale || gen !== accountGenRef.current) {
          return { status: 'stale' }
        }
        if (!result.ok) {
          return result.reason === 'signed-out'
            ? { status: 'signed-out' }
            : { status: 'unavailable' }
        }
        const prefLang = asExplanationLanguage(
          result.data.explanationLanguage?.effective
        )
        const readTab = async () => {
          // The preference update above has not painted. Hide the previous
          // tab snapshot until this read settles.
          releasePending = true
          setTabPending(true)
          return refreshTab()
        }
        if (!explanationLanguageSwitchEnabled(result.data)) {
          // The lookup uses the saved language. A replaced account still
          // refreshes the tab snapshot before that snapshot can show again.
          if (tabNeedsRefresh.current) {
            tabNeedsRefresh.current = false
            await readTab()
            if (gen !== accountGenRef.current) return { status: 'stale' }
          }
          return prefLang
            ? { status: 'resolved', language: prefLang }
            : { status: 'unavailable' }
        }
        tabNeedsRefresh.current = false
        const tab = await readTab()
        if (gen !== accountGenRef.current) {
          return { status: 'stale' }
        }
        const tabAllowsSwitch = tab.switchEnabled !== false
        const resolved = (tabAllowsSwitch ? tab.current : undefined) ?? prefLang
        return resolved
          ? { status: 'resolved', language: resolved }
          : { status: 'unavailable' }
      } finally {
        if (releasePending && gen === accountGenRef.current) setTabPending(false)
      }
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
    if (outcome.status === 'stale') return undefined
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
