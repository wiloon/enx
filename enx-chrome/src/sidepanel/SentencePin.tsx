import { useState } from 'react'
import {
  hasCapturedSentenceDocument,
  validatedSentenceSource,
} from '@/lib/readingAnchor'
import type { SentenceEntry } from '@/lib/panelHistory'
import type { PinResult } from '@/lib/readingPositionWriter'
import { sendMessageToBackground } from '@/services/api'

const unavailable = 'Pinning is unavailable for this sentence.'
const messages: Record<Extract<PinResult, { ok: false }>['code'], string> = {
  'pin-limit': 'Unpin a sentence from this book, then try again.',
  'storage-full': 'Free extension storage, then try again.',
  'write-failed': 'Could not pin the sentence. Try again.',
  'signed-out': unavailable,
  'invalid-anchor': unavailable,
  'sentence-too-large': unavailable,
  disabled: unavailable,
  unavailable,
}

export function SentencePin({
  source,
  sentence,
}: Pick<SentenceEntry, 'source' | 'sentence'>) {
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<PinResult>()
  const canPin =
    source &&
    hasCapturedSentenceDocument(source) &&
    validatedSentenceSource(source, sentence)?.owner
  const failure = result?.ok === false ? result.code : undefined
  const feedback = !canPin ? unavailable : failure && messages[failure]
  const cannotRetry =
    failure === 'disabled' ||
    failure === 'invalid-anchor' ||
    failure === 'sentence-too-large'
  const pin = async () => {
    if (!canPin || saving || result?.ok) return
    setSaving(true)
    setResult(undefined)
    try {
      const reply = await sendMessageToBackground({
        type: 'pinSentence',
        source,
        sentence,
        occurredAt: Date.now(),
      })
      setResult(reply ?? { ok: false, code: 'write-failed' })
    } catch {
      setResult({ ok: false, code: 'write-failed' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-1">
      {canPin && (
        <button
          type="button"
          className="rounded px-2 py-1 text-sm text-brand hover:bg-brand-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50"
          disabled={saving || result?.ok || cannotRetry}
          onClick={() => void pin()}
        >
          {result?.ok ? 'Pinned' : saving ? 'Pinning…' : 'Pin'}
        </button>
      )}
      {feedback && (
        <p role="status" className="text-sm text-muted-foreground">
          {feedback}
        </p>
      )}
    </div>
  )
}
