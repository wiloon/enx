import { useEffect, useState } from 'react'
import type { SentencePinSession } from '@/lib/messageContract'
import { PANEL_REQUEST_TIMEOUT_MS, type SentenceEntry } from '@/lib/panelHistory'
import type { PanelHistoryStore } from '@/lib/panelHistoryStore'
import { hasCapturedSentenceDocument, validatedSentenceSource } from '@/lib/readingAnchor'
import { sendMessageToBackground } from '@/services/api'
import { readSentencePinSession } from './useSentencePinSession'

const unavailable = 'Pinning is unavailable for this sentence.'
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
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (expiresAt === undefined) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt])

  const canPin = binding && sourceClaimOrder !== undefined && source?.tabId === tabId &&
    hasCapturedSentenceDocument(source) && source.owner === session.owner &&
    validatedSentenceSource(source, sentence)
  const saving = expiresAt !== undefined && expiresAt > now
  const reply = pin?.reply
  const pinned = reply?.ok === true
  const pinLimitReached = reply?.ok === false && reply.code === 'pin-limit'
  const saveFailed = canPin && !pinLimitReached &&
    (reply?.ok === false || (expiresAt !== undefined && !saving))
  const feedback = !canPin ? unavailable
    : pinLimitReached ? 'Pin limit reached for this book. Unpin a sentence and try again.'
    : saveFailed ? 'Could not pin the sentence. Try again.'
    : undefined

  return (
    <>
      {canPin && (
        <button
          type="button"
          className="rounded px-2 py-1 text-sm text-brand hover:bg-brand-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50"
          disabled={saving || pinned}
          onClick={() => void store.saveSentencePin(
            tabId, entry.id, sourceClaimOrder, binding, readSentencePinSession,
            () => crypto.randomUUID(), sendMessageToBackground
          )}
        >
          {pinned ? 'Pinned' : saving ? 'Pinning…' : 'Pin'}
        </button>
      )}
      {feedback && (
        <p role="status" className={`col-span-full mt-1 text-sm ${saveFailed ? 'text-destructive' : 'text-muted-foreground'}`}>
          {feedback}
        </p>
      )}
    </>
  )
}
