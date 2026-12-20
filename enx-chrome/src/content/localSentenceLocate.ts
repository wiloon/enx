import type { SentenceSource } from '@/types'
import {
  createSentenceLocate,
  type SentenceLocateDeps,
} from '@/lib/sentenceLocate'
import { isSentenceRangeVisible } from '@/lib/sentenceVisibility'
import { createSentenceScroll } from './sentenceScroll'

export const SENTENCE_CLEAR_EVENTS = ['click', 'keydown'] as const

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
      const interact = () => invalidate()
      const cleanup = () => {
        if (!pending.delete(request)) return
        request.signal.removeEventListener('abort', cleanup)
        for (const type of SENTENCE_CLEAR_EVENTS)
          doc.removeEventListener(type, interact, true)
        signal?.removeEventListener('abort', cancel)
      }
      pending.add(request)
      for (const type of SENTENCE_CLEAR_EVENTS)
        doc.addEventListener(type, interact, true)
      request.signal.addEventListener('abort', cleanup, { once: true })
      signal?.addEventListener('abort', cancel, { once: true })

      if (signal?.aborted) cancel()
      return locate(source, request.signal).finally(cleanup)
    },
  }
}
