import { useEffect, useState } from 'react'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import type { SentencePinSession } from '@/lib/messageContract'
import type { createPanelHistoryStore } from '@/lib/panelHistoryStore'
import { READING_SESSION_KEY } from '@/lib/readingPositions'
import { sendMessageToBackground } from '@/services/api'

export const readSentencePinSession = () =>
  sendMessageToBackground({ type: 'getSentencePinSession' }).catch(() => null)

export function useSentencePinSession(
  tabId: number | undefined,
  store: ReturnType<typeof createPanelHistoryStore>
) {
  const [session, setSession] = useState<SentencePinSession | null>()
  useEffect(() => {
    if (!pinnedSentencesEnabled()) return
    let generation = 0
    let entering = true
    const refresh = () => {
      const requested = ++generation
      setSession(undefined)
      void readSentencePinSession().then(value => {
        if (requested !== generation) return
        setSession(value ?? null)
        if (!entering) return
        entering = false
        if (value && tabId !== undefined) {
          void store.refreshSentencePins(tabId, value, readSentencePinSession, binding =>
            sendMessageToBackground({ type: 'listSentencePinIds', binding })
          )
        }
      })
    }
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && READING_SESSION_KEY in changes) refresh()
    }
    chrome.storage.onChanged.addListener(changed)
    refresh()
    return () => {
      generation++
      chrome.storage.onChanged.removeListener(changed)
    }
  }, [tabId, store])
  return session
}
