import { useCallback, useEffect, useRef, useState } from 'react'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'

// The panel's view of its tab's current explanation language (ADR-147). The
// content script owns the value; this holds only what it last said. Undefined
// until it answers, and when the tab has no receiver or no value.
export const useCurrentExplanationLanguage = (tabId: number | undefined) => {
  const [current, setCurrent] = useState<ExplanationLanguage | undefined>()
  // A click on a tab nobody listens on only changes the display.
  const reachable = useRef(false)
  // A read that started before a newer value arrived must not overwrite it.
  const generation = useRef(0)

  const refresh = useCallback(() => {
    if (tabId === undefined) return
    const started = generation.current
    chrome.tabs
      .sendMessage(tabId, { action: 'getCurrentExplanationLanguage' })
      .then(
        (response: { explanationLanguage?: unknown } | undefined) => {
          if (started !== generation.current) return
          reachable.current = true
          setCurrent(asExplanationLanguage(response?.explanationLanguage))
        },
        () => {
          if (started !== generation.current) return
          reachable.current = false
          setCurrent(undefined)
        }
      )
  }, [tabId])

  useEffect(() => {
    if (tabId === undefined) return
    refresh()
    const onActivated = (info: { tabId: number }) => {
      if (info.tabId === tabId) refresh()
    }
    const onUpdated = (id: number, changeInfo: { status?: string }) => {
      if (id === tabId && changeInfo.status === 'complete') refresh()
    }
    // Listens only: the background is the one replier to runtime messages.
    const onMessage = (
      message: { type?: string; explanationLanguage?: unknown },
      sender: { tab?: { id?: number } }
    ) => {
      if (message?.type !== 'currentExplanationLanguageChanged') return
      if (sender?.tab?.id !== tabId) return
      const language = asExplanationLanguage(message.explanationLanguage)
      if (!language) return
      generation.current++
      reachable.current = true
      setCurrent(language)
    }
    chrome.tabs.onActivated.addListener(onActivated)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [tabId, refresh])

  const choose = useCallback(
    (language: ExplanationLanguage) => {
      generation.current++
      setCurrent(language)
      if (tabId === undefined || !reachable.current) return
      chrome.tabs
        .sendMessage(tabId, {
          action: 'setCurrentExplanationLanguage',
          explanationLanguage: language,
        })
        .catch(() => {
          reachable.current = false
        })
    },
    [tabId]
  )

  return { current, choose }
}
