import type { SentenceSource } from '@/types'
import {
  createSentenceLocate,
  type SentenceLocateDeps,
} from '@/lib/sentenceLocate'
import { isSentenceRangeVisible } from '@/lib/sentenceVisibility'
import { createSentenceScroll } from './sentenceScroll'
import { captureTomeshelfLocate } from './tomeshelfLocate'

export const SENTENCE_CLEAR_EVENTS = ['click', 'keydown'] as const
const READER_INPUT_EVENTS = [
  ...SENTENCE_CLEAR_EVENTS,
  'wheel',
  'touchmove',
  'touchend',
  'pointerdown',
  'pointerup',
  'popstate',
] as const

type LocalLocateDeps = Omit<SentenceLocateDeps, 'scope'> & {
  scope: () => Omit<
    ReturnType<SentenceLocateDeps['scope']>,
    'highlightGeneration'
  >
}

export function createLocalSentenceLocate(
  deps: Pick<LocalLocateDeps, 'scope' | 'roots' | 'commitHighlight'> &
    Partial<LocalLocateDeps>
) {
  let generation = 0
  const pending = new Set<AbortController>()
  const locate = createSentenceLocate({
    ...createSentenceScroll(),
    visible: isSentenceRangeVisible,
    timeoutMs: 1000,
    ...deps,
    scope: () => ({ ...deps.scope(), highlightGeneration: generation }),
  })
  const invalidate = () => {
    generation++
    for (const request of pending) request.abort()
  }
  return {
    invalidate,
    locate(source: SentenceSource, signal?: AbortSignal) {
      const request = new AbortController()
      const doc = deps.scope().document
      const cancel = () => request.abort()
      const transaction = captureTomeshelfLocate(doc, cancel)
      const events = transaction ? READER_INPUT_EVENTS : SENTENCE_CLEAR_EVENTS
      const target = transaction ? (doc.defaultView ?? doc) : doc
      const interact = (event: Event) => {
        transaction?.interrupt(event)
        invalidate()
      }
      const cleanup = () => {
        if (!pending.delete(request)) return
        request.signal.removeEventListener('abort', cleanup)
        for (const type of events)
          target.removeEventListener(type, interact, true)
        signal?.removeEventListener('abort', cancel)
      }
      pending.add(request)
      for (const type of events) target.addEventListener(type, interact, true)
      request.signal.addEventListener('abort', cleanup, { once: true })
      signal?.addEventListener('abort', cancel, { once: true })

      if (signal?.aborted) cancel()
      return locate(source, request.signal, transaction).finally(cleanup)
    },
  }
}
