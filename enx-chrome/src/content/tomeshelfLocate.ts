import type { LocateTransaction } from '@/lib/sentenceLocate'
import { isTomeshelfGenerator, tomeshelfBookId } from '@/lib/siteAdapters'

const RETRY_MS = 25
const READER_LIFETIME_MS = 5000

type Acknowledgement = {
  requestId: string
  bookId: string
  document: number
  render: number
  token: number
}

function numbered(value: number) {
  return Number.isSafeInteger(value) && value > 0
}

function coordinates(article: Element, range: Range) {
  const start = range.startContainer
  const element = start.parentElement?.closest('[data-tomeshelf-block]')
  if (!element || element === article || !article.contains(element)) return null
  const block = Number(element.getAttribute('data-tomeshelf-block'))
  if (!numbered(block)) return null
  const prefix = article.ownerDocument.createRange()
  prefix.selectNodeContents(element)
  prefix.setEnd(start, range.startOffset)
  const offset = prefix.toString().length
  return offset < (element.textContent?.length ?? 0) ? { block, offset } : null
}

function waitToRetry(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, RETRY_MS)
    signal.addEventListener('abort', finish, { once: true })
  })
}

function waitForGestureEnd(
  target: EventTarget,
  start: string,
  expires: number
) {
  return new Promise<boolean>(resolve => {
    const events = ['click', 'touchmove', 'touchend']
    let end = start === 'touchmove' ? 'touchend' : 'click'
    const finish = (ended: boolean) => {
      clearTimeout(timer)
      for (const type of events) target.removeEventListener(type, onInput, true)
      resolve(ended)
    }
    const onInput = (event: Event) => {
      if (event.type === 'touchmove') end = 'touchend'
      else if (event.type === end) finish(true)
    }
    const timer = setTimeout(() => finish(false), expires - performance.now())
    for (const type of events) target.addEventListener(type, onInput, true)
  })
}

export function captureTomeshelfLocate(
  doc: Document,
  abort: () => void
): (LocateTransaction & { interrupt(event: Event): void }) | undefined {
  if (!isTomeshelfGenerator(doc)) return
  const liveArticle = () => doc.getElementById('tomeshelf-content')
  const candidate = liveArticle()
  if (
    candidate?.localName !== 'article' ||
    candidate.dataset.tomeshelfLocate !== '1'
  )
    return

  const article = candidate
  const address = doc.defaultView?.location.href
  const bookId = tomeshelfBookId(doc)
  const documentIndex = Number(article.dataset.tomeshelfDocument)
  const renderAttribute = article.dataset.tomeshelfRender
  const render = Number(renderAttribute)
  let ack: Acknowledgement | undefined
  let expires = Infinity
  let interrupted = false
  let gestureEnd: Promise<boolean> | undefined
  const current = () =>
    !!bookId &&
    numbered(documentIndex) &&
    !!renderAttribute?.trim() &&
    Number.isFinite(render) &&
    liveArticle() === article &&
    doc.defaultView?.location.href === address &&
    article.dataset.tomeshelfLocate === '1' &&
    article.dataset.tomeshelfRender === renderAttribute &&
    Number(article.dataset.tomeshelfDocument) === documentIndex &&
    tomeshelfBookId(doc) === bookId &&
    performance.now() < expires

  function attempt() {
    if (!bookId) return
    const requestId = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const started = performance.now()
    const acknowledge = (event: Event) => {
      const detail = (event as CustomEvent<Partial<Acknowledgement> | null>)
        .detail
      if (
        !ack &&
        event.target === article &&
        detail?.requestId === requestId &&
        detail.render === render &&
        detail.bookId === bookId &&
        detail.document === documentIndex &&
        typeof detail.token === 'number' &&
        numbered(detail.token)
      ) {
        ack = {
          requestId,
          bookId,
          document: documentIndex,
          render,
          token: detail.token,
        }
        expires = started + READER_LIFETIME_MS
      }
    }
    article.addEventListener('tomeshelf:locate-ack', acknowledge)
    try {
      article.dispatchEvent(
        new CustomEvent('tomeshelf:locate-begin', {
          detail: { requestId, render },
        })
      )
    } finally {
      article.removeEventListener('tomeshelf:locate-ack', acknowledge)
    }
  }

  return {
    current,
    async begin(resolve, signal) {
      const observer = new MutationObserver(() => {
        if (!current()) abort()
      })
      observer.observe(doc, {
        subtree: true,
        childList: true,
        attributeFilter: [
          'data-tomeshelf-render',
          'data-tomeshelf-locate',
          'data-tomeshelf-document',
          'content',
          'id',
        ],
      })
      signal.addEventListener('abort', () => observer.disconnect(), {
        once: true,
      })
      for (
        let range = resolve();
        range && coordinates(article, range);
        range = resolve()
      ) {
        attempt()
        if (ack) return true
        if (signal.aborted || !current()) break
        await waitToRetry(signal)
      }
      return false
    },
    completion(range) {
      const point = coordinates(article, range)
      if (!ack || !point || !current()) return null
      const detail = { ...ack, ...point }
      return () => {
        ack = undefined
        article.dispatchEvent(
          new CustomEvent('tomeshelf:locate-complete', { detail })
        )
      }
    },
    interrupt(event) {
      interrupted = true
      if (
        ack &&
        (event.type === 'pointerdown' ||
          event.type === 'pointerup' ||
          event.type === 'touchmove')
      ) {
        gestureEnd = waitForGestureEnd(
          doc.defaultView ?? doc,
          event.type,
          expires
        )
      }
    },
    async cancel() {
      if (!ack) return
      const detail = ack
      ack = undefined
      const dispatch = () => {
        article.dispatchEvent(
          new CustomEvent('tomeshelf:locate-cancel', { detail })
        )
      }
      // A press or drag revokes writes immediately. Let the reader discard on
      // click or touchend before a matching cancel could restore the departure.
      if (gestureEnd) {
        void gestureEnd.then(ended => {
          if (ended) setTimeout(dispatch, 0)
        })
        return
      }
      if (interrupted) await new Promise(resolve => setTimeout(resolve, 0))
      dispatch()
    },
  }
}
