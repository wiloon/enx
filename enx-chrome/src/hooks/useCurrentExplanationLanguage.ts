import { useCallback, useEffect, useRef, useState } from 'react'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import type { CurrentExplanationLanguageChanged, ExplanationLanguageAuthorityChanged } from '@/lib/messageContract'
import { sendToTab } from '@/lib/messaging'

type Snapshot = {
  current: ExplanationLanguage | undefined
  switchEnabled: boolean | undefined
}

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
  const latestRead = useRef<Promise<Snapshot> | undefined>(undefined)
  // Unknown until frame 0 answers. Null means frame 0 owns the language.
  const authority = useRef<string | null | undefined>(undefined)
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
      sendToTab(tabId, {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: language,
      }, { frameId: 0 })
        .catch(() => {
          if (reading === readId.current) reachable.current = 'no'
        })
    },
    [tabId]
  )

  const invalidateReads = useCallback(() => {
    readId.current++
    latestRead.current = undefined
    authority.current = undefined
  }, [])

  // Account loss drops an in-flight tab read and the previous account's snapshot.
  const reset = useCallback(() => {
    invalidateReads()
    unsent.current = undefined
    reachable.current = 'unknown'
    updateCurrent(undefined)
    updateSwitchEnabled(undefined)
    setInitialized(tabId === undefined)
  }, [tabId, invalidateReads, updateCurrent, updateSwitchEnabled])

  const refresh = useCallback((): Promise<Snapshot> => {
    const snapshot = () => ({
      current: currentRef.current,
      switchEnabled: switchEnabledRef.current,
    })
    if (tabId === undefined) {
      return Promise.resolve({ current: undefined, switchEnabled: undefined })
    }
    const started = broadcastGeneration.current
    const reading = ++readId.current
    const currentSnapshot = async () => {
      await latestRead.current
      return snapshot()
    }
    reachable.current = 'unknown'
    const pending: Promise<Snapshot> = sendToTab(tabId, {
      action: 'getCurrentExplanationLanguage',
    }, { frameId: 0 })
      .then(
        response => {
          if (reading !== readId.current) return currentSnapshot()
          authority.current = response?.documentId ?? null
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
          if (reading !== readId.current) return currentSnapshot()
          authority.current = null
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
    latestRead.current = pending
    void pending.then(() => {
      if (latestRead.current === pending) latestRead.current = undefined
    })
    return pending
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
      message: CurrentExplanationLanguageChanged | ExplanationLanguageAuthorityChanged,
      sender: chrome.runtime.MessageSender
    ) => {
      if (sender?.tab?.id !== tabId) return
      const frameId = sender.frameId ?? 0
      if (message?.type === 'explanationLanguageAuthorityChanged' && frameId === 0) {
        reset()
        void refresh()
        return
      }
      if (message?.type !== 'currentExplanationLanguageChanged') return
      if (sender.frameId !== undefined && authority.current === undefined) {
        // A language change can arrive after the in-flight authority read sampled it.
        void refresh()
        return
      }
      if (frameId === 0 ? typeof authority.current === 'string' : authority.current !== sender.documentId) return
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
  }, [tabId, refresh, reset, updateCurrent, updateSwitchEnabled, invalidateReads])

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
