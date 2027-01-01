import { useCallback, useEffect, useRef, useState } from 'react'
import type { BackgroundRequest, SentencePinSession } from '@/lib/messageContract'
import { PANEL_REQUEST_TIMEOUT_MS, type SentenceEntry } from '@/lib/panelHistory'
import type { PanelHistoryStore } from '@/lib/panelHistoryStore'
import { hasCapturedSentenceDocument, validatedSentenceSource } from '@/lib/readingAnchor'
import { sendMessageToBackground } from '@/services/api'
import type { TomeshelfExcerptResult } from '@/types'
import { readSentencePinSession } from './useSentencePinSession'

const unavailable = 'Pinning is unavailable for this sentence.'
const actionClass = 'rounded px-2 py-1 text-sm text-brand hover:bg-brand-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50'

function ExcerptFeedback({ request }: { request: NonNullable<SentenceEntry['pin']>['request'] }) {
  const { binding, requestId: key, source: { tabId, frameId, documentId } } = request
  const captureId = request.source.readerExcerpt?.captureId
  const [status, setStatus] = useState<TomeshelfExcerptResult | 'saving'>('saving')
  const discarded = useRef(false)
  const loadResult = useCallback((retry: boolean) => sendMessageToBackground({
    type: 'pinnedExcerptResult', tabId, frameId, documentId, binding, key, retry,
  }).catch(() => null), [tabId, frameId, documentId, binding, key])
  useEffect(() => {
    let mounted = true
    const discard = () => {
      discarded.current = true
      setStatus(previous => previous === 'saved' ? previous : null)
    }
    const onMessage = (message: BackgroundRequest, sender: chrome.runtime.MessageSender) => {
      if (message && 'type' in message && message.type === 'pinnedExcerptInvalidated' && message.captureId === captureId &&
          sender.tab?.id === tabId && sender.documentId === documentId && sender.frameId === frameId) discard()
    }
    const onTabUpdated = (id: number, change: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId && change.status === 'loading') discard()
    }
    chrome.runtime.onMessage.addListener(onMessage)
    chrome.tabs.onUpdated.addListener(onTabUpdated)
    void loadResult(false).then(result => {
      if (mounted && !discarded.current) setStatus(result ?? null)
    })
    return () => {
      mounted = false
      chrome.runtime.onMessage.removeListener(onMessage)
      chrome.tabs.onUpdated.removeListener(onTabUpdated)
    }
  }, [tabId, frameId, documentId, captureId, loadResult])
  if (!status) return null
  const failed = status === 'failed' || status === 'retry'
  return (
    <div className="col-span-full mt-1 flex flex-wrap items-center gap-x-2">
      <p role="status" className={failed ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
        {status === 'saved' ? 'Saved to Tomeshelf.'
          : status === 'saving' ? 'Saving to Tomeshelf…' : 'Could not confirm the Tomeshelf save.'}
      </p>
      {status === 'retry' && (
        <button type="button" className={actionClass} onClick={() => {
          setStatus('saving')
          void loadResult(true).then(result => {
            if (!discarded.current) setStatus(result ?? null)
          })
        }}>
          Retry Tomeshelf save
        </button>
      )}
    </div>
  )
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
  const positionFailed = reply?.ok === true && reply.positionFailed
  const feedback = !canPin ? unavailable
    : pinLimitReached ? 'Pin limit reached for this book. Unpin a sentence and try again.'
    : saveFailed ? 'Could not pin the sentence. Try again.'
    : positionFailed ? 'Could not update the reading position.'
    : undefined

  return (
    <>
      {canPin && (
        <button
          type="button"
          className={actionClass}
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
        <p role="status" className={`col-span-full mt-1 text-sm ${saveFailed || positionFailed ? 'text-destructive' : 'text-muted-foreground'}`}>
          {feedback}
        </p>
      )}
      {pin && reply?.ok && reply.excerpt && (
        <ExcerptFeedback key={pin.request.requestId} request={pin.request} />
      )}
    </>
  )
}
