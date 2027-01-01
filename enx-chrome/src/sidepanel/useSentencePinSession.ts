import { useEffect, useState } from 'react'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import type { SentencePinSession } from '@/lib/messageContract'
import { READING_SESSION_KEY } from '@/lib/readingPositions'
import { sendMessageToBackground } from '@/services/api'

export const readSentencePinSession = () =>
  sendMessageToBackground({ type: 'getSentencePinSession' }).catch(() => null)

export function useSentencePinSession() {
  const [session, setSession] = useState<SentencePinSession | null>()
  useEffect(() => {
    if (!pinnedSentencesEnabled()) return
    let generation = 0
    const refresh = () => {
      const requested = ++generation
      setSession(undefined)
      void readSentencePinSession().then(value => {
        if (requested === generation) setSession(value ?? null)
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
  }, [])
  return session
}
