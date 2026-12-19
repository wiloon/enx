import type { ArticleText } from '@/lib/articleText'
import { normalizeWhitespace } from '@/lib/readingPositions'

interface Mark {
  start: number
  end: number
  text: string
}

interface LiveMarks {
  sentence: Range
  word?: Range
}

interface SavedHighlight {
  articleText: string
  session: object
  sentence: Mark
  word?: Mark
  live: LiveMarks
}

function captureMark(article: ArticleText, range: Range): Mark | null {
  const text = normalizeWhitespace(range.toString())
  const start = article.offsetOf(range.startContainer, range.startOffset)
  if (!text || start === null) return null
  const end = start + text.length
  if (
    start < 0 ||
    end > article.text.length ||
    article.text.slice(start, end) !== text
  )
    return null
  const exact = article.rangeOf(start, end)
  if (!exact || normalizeWhitespace(exact.toString()) !== text) return null
  // The round trip must include the same characters. Only whitespace at
  // either boundary may be outside the reconstructed range.
  if (
    range.compareBoundaryPoints(Range.START_TO_START, exact) > 0 ||
    range.compareBoundaryPoints(Range.END_TO_END, exact) < 0
  )
    return null
  const prefix = range.cloneRange()
  prefix.setEnd(exact.startContainer, exact.startOffset)
  const suffix = range.cloneRange()
  suffix.setStart(exact.endContainer, exact.endOffset)
  if (prefix.toString().trim() || suffix.toString().trim()) return null
  return { start, end, text }
}

export function captureSentenceHighlight(
  article: ArticleText,
  session: object,
  sentenceRange: Range,
  wordRange?: Range
): SavedHighlight | null {
  const sentence = captureMark(article, sentenceRange)
  const word = wordRange ? captureMark(article, wordRange) : undefined
  if (!sentence || (wordRange && !word)) return null
  if (word && (word.start < sentence.start || word.end > sentence.end))
    return null
  return {
    articleText: article.text,
    session,
    sentence,
    word: word ?? undefined,
    live: { sentence: sentenceRange, word: wordRange },
  }
}

function matches(mark: Mark, other: Mark | null): boolean {
  return (
    other !== null &&
    mark.start === other.start &&
    mark.end === other.end &&
    mark.text === other.text
  )
}

function restoreMark(
  article: ArticleText,
  mark: Mark,
  live: Range
): Range | null {
  if (
    mark.start < 0 ||
    mark.end > article.text.length ||
    mark.end <= mark.start ||
    article.text.slice(mark.start, mark.end) !== mark.text
  )
    return null
  if (matches(mark, captureMark(article, live))) return live
  const range = article.rangeOf(mark.start, mark.end)
  return range && matches(mark, captureMark(article, range)) ? range : null
}

export function restoreSentenceHighlight(
  article: ArticleText,
  session: object | null,
  saved: SavedHighlight
): LiveMarks | null {
  if (session !== saved.session || article.text !== saved.articleText)
    return null
  const sentence = restoreMark(article, saved.sentence, saved.live.sentence)
  const word =
    saved.word && saved.live.word
      ? restoreMark(article, saved.word, saved.live.word)
      : undefined
  if (!sentence || (saved.word && !word)) return null
  if (
    saved.word &&
    (saved.word.start < saved.sentence.start ||
      saved.word.end > saved.sentence.end)
  )
    return null
  if (sentence === saved.live.sentence && word === saved.live.word)
    return saved.live
  return { sentence, word: word ?? undefined }
}
