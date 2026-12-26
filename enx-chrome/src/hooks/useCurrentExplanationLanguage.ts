import { useCallback, useEffect, useRef, useState } from 'react'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'

// The panel's view of its tab's current explanation language (ADR-147). The
// content script owns the value; this holds only what it last said. Undefined
// until it answers, and when the tab has no receiver or no value.
export const useCurrentExplanationLanguage = (tabId: number | undefined) => {
  const [initialized, setInitialized] = useState(tabId === undefined)
  const [current, setCurrent] = useState<ExplanationLanguage | undefined>()
  const [switchEnabled, setSwitchEnabled] = useState<boolean>()
  const currentRef = useRef<ExplanationLanguage | undefined>(undefined)
  const switchEnabledRef = useRef<boolean | undefined>(undefined)
  const readId = useRef(0)
  // A click on a tab nobody listens on only changes the display. Until a read
  // answers, the tab may still turn out to listen.
  const reachable = useRef<'unknown' | 'yes' | 'no'>('unknown')
  // A click made while a read was pending, sent once the tab answers.
  const unsent = useRef<ExplanationLanguage | undefined>(undefined)
  // A read that started before a broadcast must not overwrite that broadcast.
  const broadcastGeneration = useRef(0)

  const updateCurrent = useCallback((next: ExplanationLanguage | undefined) => {
    currentRef.current = next
    setCurrent(next)
  }, [])

  const updateSwitchEnabled = useCallback((next: boolean | undefined) => {
    switchEnabledRef.current = next
    setSwitchEnabled(next)
  }, [])

  const sendSet = useCallback(
    (language: ExplanationLanguage) => {
      if (tabId === undefined) return
      const reading = readId.current
      chrome.tabs
        .sendMessage(tabId, {
          action: 'setCurrentExplanationLanguage',
          explanationLanguage: language,
        })
        .catch(() => {
          if (reading === readId.current) reachable.current = 'no'
        })
    },
    [tabId]
  )

  const invalidateReads = useCallback(() => {
    readId.current++
  }, [])

  // Account loss drops an in-flight tab read and the previous account's snapshot.
  const reset = useCallback(() => {
    readId.current++
    unsent.current = undefined
    reachable.current = 'unknown'
    updateCurrent(undefined)
    updateSwitchEnabled(undefined)
    setInitialized(tabId === undefined)
  }, [tabId, updateCurrent, updateSwitchEnabled])

  const refresh = useCallback((): Promise<{
    current: ExplanationLanguage | undefined
    switchEnabled: boolean | undefined
  }> => {
    const snapshot = () => ({
      current: currentRef.current,
      switchEnabled: switchEnabledRef.current,
    })
    if (tabId === undefined) {
      return Promise.resolve({ current: undefined, switchEnabled: undefined })
    }
    const started = broadcastGeneration.current
    const reading = ++readId.current
    reachable.current = 'unknown'
    return chrome.tabs
      .sendMessage(tabId, {
        action: 'getCurrentExplanationLanguage',
      })
      .then(
        (
          response:
            | { explanationLanguage?: unknown; switchEnabled?: boolean }
            | undefined
        ) => {
          if (reading !== readId.current) return snapshot()
          // Reachability holds even when a newer value makes this read stale.
          reachable.current = 'yes'
          setInitialized(true)
          if (started !== broadcastGeneration.current) return snapshot()
          const pending = unsent.current
          unsent.current = undefined
          if (pending && response?.switchEnabled !== false) {
            sendSet(pending)
            return snapshot()
          }
          const nextCurrent = asExplanationLanguage(response?.explanationLanguage)
          updateCurrent(nextCurrent)
          updateSwitchEnabled(response?.switchEnabled)
          return { current: nextCurrent, switchEnabled: response?.switchEnabled }
        },
        () => {
          if (reading !== readId.current) return snapshot()
          reachable.current = 'no'
          setInitialized(true)
          if (started !== broadcastGeneration.current) return snapshot()
          const pending = unsent.current
          unsent.current = undefined
          updateSwitchEnabled(undefined)
          if (pending) return { current: currentRef.current, switchEnabled: undefined }
          updateCurrent(undefined)
          return { current: undefined, switchEnabled: undefined }
        }
      )
  }, [tabId, sendSet, updateCurrent, updateSwitchEnabled])

  useEffect(() => {
    if (tabId === undefined) return
    void refresh()
    const onActivated = (info: { tabId: number }) => {
      if (info.tabId === tabId) {
        setInitialized(false)
        void refresh()
      }
    }
    const onUpdated = (id: number, changeInfo: { status?: string }) => {
      if (id === tabId && changeInfo.status === 'complete') {
        setInitialized(false)
        void refresh()
      }
    }
    // Listens only: the background is the one replier to runtime messages.
    const onMessage = (
      message: { type?: string; explanationLanguage?: unknown; switchEnabled?: boolean },
      sender: { tab?: { id?: number } }
    ) => {
      if (message?.type !== 'currentExplanationLanguageChanged') return
      if (sender?.tab?.id !== tabId) return
      const language = asExplanationLanguage(message.explanationLanguage)
      if (message.switchEnabled !== undefined) updateSwitchEnabled(message.switchEnabled)
      setInitialized(true)
      broadcastGeneration.current++
      reachable.current = 'yes'
      // The tab's own newer value wins over a click still waiting to be sent.
      unsent.current = undefined
      updateCurrent(language)
    }
    chrome.tabs.onActivated.addListener(onActivated)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      invalidateReads()
      unsent.current = undefined
      chrome.tabs.onActivated.removeListener(onActivated)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [tabId, refresh, updateCurrent, updateSwitchEnabled, invalidateReads])

  const choose = useCallback(
    (language: ExplanationLanguage) => {
      if (switchEnabled === false) return
      updateCurrent(language)
      if (reachable.current === 'unknown') unsent.current = language
      else if (reachable.current === 'yes') sendSet(language)
    },
    [sendSet, switchEnabled, updateCurrent]
  )

  return { current, choose, switchEnabled, initialized, refresh, reset }
}
