import { useEffect, useState } from 'react'
import { pinnedSentencesEnabled } from '@/config/pinnedSentences'
import type { SentencePinSession } from '@/lib/messageContract'
import { PANEL_REQUEST_TIMEOUT_MS, type SentenceEntry } from '@/lib/panelHistory'
import type { PanelHistoryStore } from '@/lib/panelHistoryStore'
import { hasCapturedSentenceDocument, validatedSentenceSource } from '@/lib/readingAnchor'
import { READING_SESSION_KEY } from '@/lib/readingPositions'
import { sendMessageToBackground } from '@/services/api'

const unavailable = 'Pinning is unavailable for this sentence.'
const readSession = () =>
  sendMessageToBackground({ type: 'getSentencePinSession' }).catch(() => null)

export function useSentencePinSession() {
  const [session, setSession] = useState<SentencePinSession | null>(null)
  useEffect(() => {
    if (!pinnedSentencesEnabled()) return
    let generation = 0
    const refresh = () => {
      const requested = ++generation
      setSession(null)
      void readSession().then(value => {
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

export function SentencePin({ entry, store, tabId, session }: {
  entry: SentenceEntry
  store: PanelHistoryStore
  tabId: number
  session: SentencePinSession | null
}) {
  const { source, sentence, sourceClaimOrder } = entry
  const binding = session?.binding
  const pin = binding && entry.pin?.request.binding === binding ? entry.pin : undefined
  const expiresAt = pin && !pin.reply ? pin.startedAt + PANEL_REQUEST_TIMEOUT_MS : undefined
  const [, refresh] = useState(0)
  useEffect(() => {
    if (expiresAt === undefined || expiresAt <= Date.now()) return
    const timer = setTimeout(() => refresh(value => value + 1), expiresAt - Date.now())
    return () => clearTimeout(timer)
  }, [expiresAt])

  const canPin = binding && sourceClaimOrder !== undefined && source?.tabId === tabId &&
    hasCapturedSentenceDocument(source) && source.owner === session.owner &&
    validatedSentenceSource(source, sentence)
  const saving = expiresAt !== undefined && expiresAt > Date.now()
  const reply = pin?.reply
  const pinned = reply?.ok === true
  const feedback = !canPin ? unavailable
    : reply?.ok === false && reply.code === 'pin-limit' ? 'Unpin a sentence from this book, then try again.'
    : reply?.ok === false || (expiresAt !== undefined && !saving) ? 'Could not pin the sentence. Try again.'
    : undefined

  return (
    <>
      {canPin && (
        <button
          type="button"
          className="rounded px-2 py-1 text-sm text-brand hover:bg-brand-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50"
          disabled={saving || pinned}
          onClick={() => void store.saveSentencePin(
            tabId, entry.id, sourceClaimOrder, binding, readSession,
            () => crypto.randomUUID(), sendMessageToBackground
          )}
        >
          {pinned ? 'Pinned' : saving ? 'Pinning…' : 'Pin'}
        </button>
      )}
      {feedback && (
        <p role="status" className="col-span-full text-sm text-muted-foreground">
          {feedback}
        </p>
      )}
    </>
  )
}
