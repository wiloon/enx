import { tomeshelfBookId } from '@/lib/siteAdapters'
import type { TomeshelfExcerptResult, TomeshelfExcerptSource } from '@/types'
import { tomeshelfArticle, tomeshelfPoint, tomeshelfRequestId } from './tomeshelfCoordinates'

const ACK_EVENT = 'tomeshelf:excerpt-save-ack'
const ACK_TIMEOUT_MS = 2500

function liveReader(doc: Document) {
  const article = tomeshelfArticle(doc)
  const bookId = tomeshelfBookId(doc)
  const document = Number(article?.dataset.tomeshelfDocument)
  const render = Number(article?.dataset.tomeshelfRender)
  if (article?.dataset.tomeshelfExcerptSave === '1' && bookId &&
      Number.isSafeInteger(document) && document > 0 &&
      article.dataset.tomeshelfRender?.trim() && Number.isFinite(render)) {
    return { article, bookId, document, render }
  }
}

function sendExcerpt(
  article: HTMLElement,
  { bookId, document, render, range }: TomeshelfExcerptSource,
  idempotencyKey: string,
  signal: AbortSignal
) {
  const requestId = tomeshelfRequestId()
  return new Promise<TomeshelfExcerptResult>(resolve => {
    const finish = (result: TomeshelfExcerptResult) => {
      clearTimeout(timer)
      article.removeEventListener(ACK_EVENT, acknowledge)
      signal.removeEventListener('abort', cancel)
      resolve(result)
    }
    const cancel = () => finish(null)
    const acknowledge = (event: Event) => {
      const ack = (event as CustomEvent).detail
      if (event.target !== article || ack?.requestId !== requestId) return
      if (ack.status === 'saved' && Number.isSafeInteger(ack.id) && ack.id > 0) finish('saved')
      if (ack.status === 'failed') finish('retry')
      if (ack.status === 'stale') finish(null)
      if (['invalid', 'conflict', 'unauthorized', 'unavailable'].includes(ack.status)) finish('failed')
    }
    const timer = setTimeout(() => finish('retry'), ACK_TIMEOUT_MS)
    article.addEventListener(ACK_EVENT, acknowledge)
    signal.addEventListener('abort', cancel, { once: true })
    article.dispatchEvent(new CustomEvent('tomeshelf:excerpt-save', {
      detail: {
        requestId, idempotencyKey, bookId, document, render,
        range: {
          start: { block: range.start.block, offset: range.start.offset },
          end: { block: range.end.block, offset: range.end.offset },
        },
      },
    }))
  })
}

function excerptAttempt(send: () => Promise<TomeshelfExcerptResult>) {
  let retryable = false
  const run = () => {
    retryable = false
    return send().then(result => {
      retryable = result === 'retry'
      return result
    })
  }
  let pending = run()
  return (retry: boolean) => {
    if (retry && retryable) pending = run()
    return pending
  }
}

export function createTomeshelfExcerpt(doc: Document, invalidate: (captureId: string) => void) {
  let reader: ReturnType<typeof liveReader>
  let lifetime = new AbortController()
  let captureId: string | undefined
  const attempts = new Map<string, ReturnType<typeof excerptAttempt>>()
  const observer = new MutationObserver(() => refresh())
  function clear() {
    if (captureId && attempts.size) invalidate(captureId)
    observer.disconnect()
    lifetime.abort()
    lifetime = new AbortController()
    attempts.clear()
    reader = undefined
    captureId = undefined
  }
  function refresh() {
    const live = liveReader(doc)
    if (reader && (reader.article !== live?.article || reader.bookId !== live?.bookId ||
        reader.document !== live?.document || reader.render !== live?.render)) clear()
    return live
  }
  return {
    clear,
    capture(range: Range, binding: string): TomeshelfExcerptSource | undefined {
      const live = refresh()
      if (!live || range.collapsed) return
      const { article, ...identity } = live
      const start = tomeshelfPoint(article, range.startContainer, range.startOffset, false)
      const end = tomeshelfPoint(article, range.endContainer, range.endOffset)
      if (!start || !end || start.block > end.block ||
          (start.block === end.block && start.offset >= end.offset)) return
      if (!captureId) {
        reader = live
        captureId = tomeshelfRequestId()
        observer.observe(doc, {
          subtree: true, childList: true,
          attributeFilter: ['id', 'content', 'data-tomeshelf-excerpt-save',
            'data-tomeshelf-document', 'data-tomeshelf-render'],
        })
      }
      return { ...identity, captureId, binding, range: { start, end } }
    },
    begin(source: TomeshelfExcerptSource, key: string) {
      const live = refresh()
      if (!live || !captureId || source.captureId !== captureId || source.bookId !== live.bookId ||
          source.document !== live.document || source.render !== live.render) return false
      if (!attempts.has(key)) {
        const signal = lifetime.signal
        attempts.set(key, excerptAttempt(() => sendExcerpt(live.article, source, key, signal)))
      }
      return true
    },
    async result(key: string, retry: boolean) {
      refresh()
      const attempt = attempts.get(key)
      if (!attempt) return null
      const result = await attempt(retry)
      refresh()
      return attempts.get(key) === attempt ? result : null
    },
  }
}
