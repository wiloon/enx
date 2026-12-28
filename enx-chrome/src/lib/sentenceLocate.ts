import type { SentenceSource } from '@/types'
import { ownsSentenceSource } from '@/lib/readingAnchor'
import { savedPageKey } from '@/lib/savedPagesStore'
import { readArticleText } from '@/lib/articleText'
import { normalizeWhitespace, type ReadingAnchor } from '@/lib/readingPositions'

export function resolveSentenceAnchor(
  roots: readonly Node[],
  anchor: ReadingAnchor
): Range | null {
  const { sentence, before, after } = anchor
  const article = readArticleText(roots)
  const { text } = article
  if (!sentence) return null
  let match = -1
  for (
    let at = text.indexOf(sentence);
    at >= 0;
    at = text.indexOf(sentence, at + 1)
  ) {
    const end = at + sentence.length
    if (
      before
        ? text.slice(Math.max(0, at - before.length), at) !== before
        : at !== 0
    )
      continue
    if (after ? !text.startsWith(after, end) : end !== text.length) continue
    if (match !== -1) return null
    match = at
  }
  if (match === -1) return null
  const range = article.rangeOf(match, match + sentence.length)
  return range && isExactRange(range, sentence) ? range : null
}

function isExactRange(range: Range, sentence: string): boolean {
  return (
    range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    normalizeWhitespace(range.toString()) === sentence
  )
}

export interface LocateScope {
  document: Document
  navigationGeneration: number
  learningSession: object | null
  accountGeneration: number
  subject: string | null
  url: string
  /** Bump on external loss of highlight ownership, including interaction, clear and replacement. */
  highlightGeneration: number
}

export interface LocateOperation {
  signal: AbortSignal
  /** Every deferred viewport mutation must run through this synchronous guard. */
  mutate: (write: () => void) => void
}

export interface ScrollPosition {
  target: Window | Element
  x: number
  y: number
}

export interface LocateTransaction {
  current(): boolean
  begin(resolve: () => Range | null, signal: AbortSignal): Promise<boolean>
  completion(range: Range): (() => void) | null
  cancel(): Promise<void>
}

export interface SentenceLocateDeps {
  scope(): LocateScope
  roots(): readonly Node[]
  snapshotScroll(range: Range): ScrollPosition[]
  /** Reveal and settle using guarded viewport writes, leaving highlight ownership alone. */
  reveal(
    range: Range,
    operation: LocateOperation,
    resolve: () => Range | null
  ): Promise<void>
  /** Restore both axes without smooth scrolling, and await settlement. */
  restore(scroll: ScrollPosition[], operation: LocateOperation): Promise<void>
  visible(range: Range): boolean
  /** A successful commit preserves ownership for already queued Locate requests. */
  commitHighlight(range: Range): void
  timeoutMs: number
}

// The operation owns its mutation authority only until completion, cancellation
// or timeout. Adapters must route delayed writes and cleanup through mutate.
async function boundedOperation(
  run: (operation: LocateOperation) => Promise<void | false>,
  current: () => boolean,
  timeoutMs: number,
  cancellation?: AbortSignal
): Promise<boolean> {
  const lifetime = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: () => void = () => {}
  const active = () =>
    !lifetime.signal.aborted && !cancellation?.aborted && current()
  try {
    if (!active()) return false
    const stopped = new Promise<boolean>(resolve => {
      cancel = () => {
        lifetime.abort()
        resolve(false)
      }
      timer = setTimeout(cancel, timeoutMs)
      cancellation?.addEventListener('abort', cancel, { once: true })
    })
    return await Promise.race([
      stopped,
      run({
        signal: lifetime.signal,
        mutate: write => {
          if (active()) write()
        },
      }).then(
        result => result !== false && active(),
        () => false
      ),
    ])
  } catch {
    return false
  } finally {
    lifetime.abort()
    clearTimeout(timer)
    cancellation?.removeEventListener('abort', cancel)
  }
}

export function createSentenceLocate(deps: SentenceLocateDeps) {
  let tail = Promise.resolve()
  return (
    source: SentenceSource,
    signal?: AbortSignal,
    transaction?: LocateTransaction
  ): Promise<boolean> => {
    const captured = { ...deps.scope() }
    const pageKey = savedPageKey(captured.url)
    const samePage = (now: LocateScope) =>
      now.document === captured.document &&
      now.navigationGeneration === captured.navigationGeneration &&
      savedPageKey(now.url) === pageKey
    const current = (now: LocateScope) =>
      samePage(now) &&
      captured.learningSession !== null &&
      now.learningSession === captured.learningSession &&
      now.accountGeneration === captured.accountGeneration &&
      now.subject === captured.subject &&
      now.highlightGeneration === captured.highlightGeneration &&
      ownsSentenceSource(source, now.subject) &&
      !signal?.aborted
    const run = async () => {
      if (
        !pageKey ||
        savedPageKey(source.anchor.sourceUrl) !== pageKey ||
        !current(deps.scope())
      )
        return false
      const valid = () =>
        current(deps.scope()) && (transaction?.current() ?? true)
      const resolve = () => {
        const range = resolveSentenceAnchor(deps.roots(), source.anchor)
        return range?.startContainer.ownerDocument === captured.document
          ? range
          : null
      }
      const range = resolve()
      if (!range || !valid()) return false
      const saved = new Map<Window | Element, ScrollPosition>()
      const capture = (range: Range) => {
        if (transaction) return range
        for (const position of deps.snapshotScroll(range)) {
          if (!saved.has(position.target)) saved.set(position.target, position)
        }
        return range
      }
      capture(range)
      try {
        if (
          (await boundedOperation(
            async operation => {
              const freshRange = () => {
                if (!valid() || operation.signal.aborted) return null
                const fresh = resolve()
                return fresh && capture(fresh)
              }
              if (
                transaction &&
                !(await transaction.begin(freshRange, operation.signal))
              )
                return false
              const first = transaction ? freshRange() : range
              if (!first) return false
              return deps.reveal(first, operation, freshRange)
            },
            valid,
            deps.timeoutMs,
            signal
          )) &&
          valid()
        ) {
          const fresh = resolve()
          if (
            fresh &&
            deps.visible(fresh) &&
            valid() &&
            isExactRange(fresh, source.anchor.sentence)
          ) {
            const complete = transaction?.completion(fresh)
            if (!transaction || complete) {
              deps.commitHighlight(fresh)
              complete?.()
              return true
            }
          }
        }
      } catch {
        // A failed adapter or live range still requires restoration.
      } finally {
        if (transaction) await transaction.cancel()
      }
      if (transaction) return false
      // Reveal and restoration own viewport writes only. The current sentence
      // highlight remains with its existing owner until a successful commit.
      await boundedOperation(
        operation => deps.restore([...saved.values()], operation),
        () => samePage(deps.scope()),
        deps.timeoutMs
      )
      return false
    }
    const result = tail.then(run).catch(() => false)
    tail = result.then(() => {})
    return result
  }
}
