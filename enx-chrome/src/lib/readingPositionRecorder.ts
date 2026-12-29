// The tab's half of reading positions (ADR-081 Decision 2, ADR-082): each
// lookup or translation becomes an anchor validated against the article and
// goes to the background writer at once; the writer debounces. A tab going
// hidden or away asks it to write now.

import { readArticleText } from '@/lib/articleText'
import {
  buildReadingAnchor,
  readingBook,
  validatedSentenceSource,
} from '@/lib/readingAnchor'
import type { NotSavedCode } from '@/lib/readingPositionResume'
import type { BackgroundRequest } from '@/lib/messageContract'
import { savedPageKey } from '@/lib/savedPagesStore'
import type { SiteAdapter } from '@/lib/siteAdapters'

export type ReadingPositionMessage = Extract<
  BackgroundRequest,
  { type: 'recordReadingPosition' | 'flushReadingPositions' }
>

interface RecordingSession {
  owner: string
  positionSession: string
  current: () => boolean
}

export interface ReadingPositionRecorderDeps {
  /** Resolves with the writer's reply, once the write is done. */
  send: (message: ReadingPositionMessage) => Promise<unknown>
  captureSession: () => RecordingSession | undefined
  refreshSession: () => void
  now: () => number
  page: () => {
    href: string
    title: string
    adapter: Pick<SiteAdapter, 'bookKey'>
  }
  /** A sentence on this page went to the writer. */
  onRecorded?: () => void
  /** The writer could not store it; the previous position stands. */
  onNotSaved?: (code: NotSavedCode) => void
}

const notSavedCode = (reply: unknown): NotSavedCode | null => {
  const code = (reply as { ok?: boolean; code?: unknown } | null)?.code
  return code === 'storage-full' || code === 'write-failed' ? code : null
}

export function createReadingPositionRecorder(
  deps: ReadingPositionRecorderDeps
) {
  let article: readonly Element[] = []
  let unflushed: RecordingSession | undefined

  const capture = (sentence: Range) => {
    const occurredAt = deps.now()
    if (article.length === 0) return undefined
    const { href, title, adapter } = deps.page()
    const book = readingBook(adapter, href)
    if (!book) return undefined
    const text = readArticleText(article)
    const anchor = buildReadingAnchor(
      text.text,
      text.offsetOf(sentence.startContainer, sentence.startOffset),
      sentence.toString(),
      { sourceUrl: book.sourceUrl, title },
      occurredAt
    )
    return anchor ? { bookKey: book.bookKey, anchor } : undefined
  }

  let articleUrl: string | null = null
  return {
    /** The lookup area anchors are measured in; empty records nothing. */
    setArticle(roots: readonly Element[]) {
      article = roots
      articleUrl = savedPageKey(deps.page().href)
    },

    articleAt(sourceUrl: string) {
      return articleUrl === sourceUrl ? article.filter(root => root.isConnected) : []
    },

    hasArticle(roots: readonly Element[]) {
      return article === roots && roots.every(root => root.isConnected)
    },

    /**
     * Records the text `sentence` spans as the book's position. Returns
     * false, sending nothing, when it can't be located in the article.
     */
    record(sentence: Range): boolean {
      const session = deps.captureSession()
      if (!session) return false
      const source = capture(sentence)
      if (!source) return false
      const { owner, positionSession, current } = session
      void deps
        .send({ type: 'recordReadingPosition', ...source, owner, positionSession })
        .then(reply => {
          if (!current()) return
          if ((reply as { code?: unknown } | null)?.code === 'signed-out') {
            deps.refreshSession()
            return
          }
          const code = notSavedCode(reply)
          if (code) deps.onNotSaved?.(code)
        })
      unflushed = session
      deps.onRecorded?.()
      return true
    },

    sentenceSource(range: Range, sentence: string) {
      return validatedSentenceSource(capture(range), sentence)
    },

    /** The book this page belongs to, or null for an address with none. */
    bookKey(): string | null {
      const { href, adapter } = deps.page()
      return readingBook(adapter, href)?.bookKey ?? null
    },

    /** Asks the writer to write what this tab sent; best effort. */
    flush() {
      const session = unflushed
      unflushed = undefined
      if (!session?.current()) return
      void deps.send({ type: 'flushReadingPositions', positionSession: session.positionSession })
    },
  }
}
