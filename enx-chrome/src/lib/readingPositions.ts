// Reading anchor validation and the shape of historical local book records.

import type { ReadingAnchor } from '@/types'
export type { ReadingAnchor } from '@/types'

import { savedPageKey } from '@/lib/savedPagesStore'

export const STORAGE_PREFIX = 'readingPositions:'
export const storageKeyFor = (userId: string) => `${STORAGE_PREFIX}${userId}`

export const MAX_SENTENCE_BYTES = 1024
export const ANCHOR_CONTEXT_CHARS = 32

export interface PinnedSentence {
  id: string
  anchor: ReadingAnchor
}

export interface BookRecord {
  position?: ReadingAnchor
  pins?: PinnedSentence[]
  /** Last open or write, epoch ms; the least recent book is evicted first. */
  touchedAt: number
}

export interface UserBooks {
  books: Record<string, BookRecord>
}

export type AnchorRejection = 'invalid-anchor' | 'sentence-too-large'

const utf8 = new TextEncoder()
export const utf8Bytes = (text: string) => utf8.encode(text).length

export const normalizeWhitespace = (text: string) =>
  text.replace(/\s+/g, ' ').trim()

const isPageKey = (value: unknown): value is string =>
  typeof value === 'string' && savedPageKey(value) === value

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

const isContext = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= ANCHOR_CONTEXT_CHARS

const isAnchor = (value: unknown): value is ReadingAnchor => {
  const a = (value ?? {}) as Partial<ReadingAnchor>
  return (
    typeof a.sentence === 'string' &&
    a.sentence !== '' &&
    normalizeWhitespace(a.sentence) === a.sentence &&
    isContext(a.before) &&
    isContext(a.after) &&
    isCount(a.offset) &&
    isCount(a.articleLength) &&
    a.offset <= a.articleLength &&
    isPageKey(a.sourceUrl) &&
    typeof a.title === 'string' &&
    typeof a.occurredAt === 'number' &&
    Number.isFinite(a.occurredAt)
  )
}

/**
 * Checks a book key and anchor that came over a message. A sentence over the
 * byte limit is refused, never truncated.
 */
export function checkAnchor(
  bookKey: unknown,
  anchor: unknown
): { ok: true; anchor: ReadingAnchor } | { ok: false; code: AnchorRejection } {
  if (!isPageKey(bookKey) || !isAnchor(anchor)) {
    return { ok: false, code: 'invalid-anchor' }
  }
  if (utf8Bytes(anchor.sentence) > MAX_SENTENCE_BYTES) {
    return { ok: false, code: 'sentence-too-large' }
  }
  const { sentence, before, after, offset, articleLength, sourceUrl } = anchor
  const { title, occurredAt } = anchor
  return {
    ok: true,
    anchor: {
      sentence,
      before,
      after,
      offset,
      articleLength,
      sourceUrl,
      title,
      occurredAt,
    },
  }
}

/** Both anchors have passed checkAnchor, which emits fields in a fixed order. */
export const sameReadingAnchor = (a: ReadingAnchor, b: ReadingAnchor) =>
  JSON.stringify(a) === JSON.stringify(b)

export const READING_SESSION_KEY = 'enx-reading-position-session'
