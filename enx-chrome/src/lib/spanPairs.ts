// Span pairs (ADR-103 Decision 5): which phrase of a sentence card's original
// says the same as which phrase of its translation or restatement. The model
// returns excerpts; they are found again in the card's own two texts, and a
// pair that cannot be placed unambiguously is dropped.

import type { CharSpan } from './wordHighlight'

export interface SpanPair {
  original: string
  translation: string
}

// A pair placed in the card: UTF-16 offsets into the two display texts.
export interface ResolvedSpanPair {
  original: CharSpan
  translation: CharSpan
}

export type SpanSide = keyof ResolvedSpanPair

const isSpanPair = (value: unknown): value is SpanPair => {
  const pair = value as Partial<SpanPair> | null
  return (
    typeof pair?.original === 'string' && typeof pair.translation === 'string'
  )
}

// Pairs as received or stored; an older reply or card has none.
export const asSpanPairs = (value: unknown): SpanPair[] =>
  Array.isArray(value) && value.every(isSpanPair) ? value : []

const collapseWhitespace = (text: string): string => text.replace(/\s+/g, ' ')

// A display text with each run of whitespace made one space; `starts[i]` and
// `ends[i]` are the display offsets that normalized code unit i covers.
const normalize = (display: string) => {
  const starts: number[] = []
  const ends: number[] = []
  let text = ''
  for (const match of display.matchAll(/\s+|\S/g)) {
    text += /\s/.test(match[0]) ? ' ' : match[0]
    starts.push(match.index)
    ends.push(match.index + match[0].length)
  }
  return { text, starts, ends }
}

const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' })
const HAN = /\p{Script=Han}/u

const isHanAt = (text: string, index: number): boolean => {
  const code = text.codePointAt(index)
  return code !== undefined && HAN.test(String.fromCodePoint(code))
}

// Whether a match may not start or end at `at`: strictly inside a word, with
// no Han character on either side (Han substrings may match).
const boundaryTest = (text: string) => {
  const words = [...wordSegmenter.segment(text)]
    .filter(s => s.isWordLike)
    .map(s => ({ start: s.index, end: s.index + s.segment.length }))
  return (at: number): boolean => {
    if (!words.some(w => w.start < at && at < w.end)) return false
    // The code point before `at` may be a surrogate pair.
    const before = (text.codePointAt(at - 2) ?? 0) > 0xffff ? at - 2 : at - 1
    return !isHanAt(text, before) && !isHanAt(text, at)
  }
}

// Finds an excerpt in one display text, as the span of its only qualifying
// occurrence (overlapping occurrences each count).
const finder = (display: string) => {
  const { text, starts, ends } = normalize(display)
  const splitsWord = boundaryTest(text)
  return (excerpt: string): CharSpan | null => {
    const needle = collapseWhitespace(excerpt.trim())
    if (!needle) return null
    const found: number[] = []
    for (
      let at = text.indexOf(needle);
      at !== -1;
      at = text.indexOf(needle, at + 1)
    ) {
      if (!splitsWord(at) && !splitsWord(at + needle.length)) found.push(at)
    }
    if (found.length !== 1) return null
    return { start: starts[found[0]], end: ends[found[0] + needle.length - 1] }
  }
}

const overlaps = (a: CharSpan, b: CharSpan): boolean =>
  a.start < b.end && b.start < a.end

export const toRange = (node: Text, { start, end }: CharSpan): Range => {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  return range
}

// The pair whose text on `side` is drawn under the point (client
// coordinates). The caret nearest a point can sit on text the pointer is not
// on, so the ranges' own boxes decide.
export const pairAtPoint = (
  node: Text,
  side: SpanSide,
  pairs: readonly ResolvedSpanPair[],
  { x, y }: { x: number; y: number }
): ResolvedSpanPair | undefined =>
  pairs.find(pair => {
    const range = toRange(node, pair[side])
    // jsdom has no layout, so its ranges have no boxes.
    if (typeof range.getClientRects !== 'function') return false
    return Array.from(range.getClientRects()).some(
      r => x >= r.left && x < r.right && y >= r.top && y < r.bottom
    )
  })

const sameSpan = (a: CharSpan, b: CharSpan): boolean =>
  a.start === b.start && a.end === b.end

export const samePair = (a: ResolvedSpanPair, b: ResolvedSpanPair): boolean =>
  sameSpan(a.original, b.original) && sameSpan(a.translation, b.translation)

export const resolveSpanPairs = (
  original: string,
  translation: string,
  pairs: readonly SpanPair[]
): ResolvedSpanPair[] => {
  const inOriginal = finder(original)
  const inTranslation = finder(translation)
  const placed = pairs.flatMap(pair => {
    const from = inOriginal(pair.original)
    const to = inTranslation(pair.translation)
    return from && to ? [{ original: from, translation: to }] : []
  })
  // Pairs sharing text on either side would make the mapping ambiguous: all of
  // them go, whatever order the model gave them in.
  return placed.filter(pair =>
    placed.every(
      other =>
        other === pair ||
        (!overlaps(pair.original, other.original) &&
          !overlaps(pair.translation, other.translation))
    )
  )
}
