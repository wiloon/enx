// Which word a selection on one of the Side Panel's reading surfaces looks up
// (ADR-103 Decision 4). Pure string logic: the component maps a DOM selection
// to a character interval within the surface's text.

import { splitDefinition } from './definitionParts'
import { snapToWordBounds, type WordBounds } from './wordSegment'

const LATIN = /\p{Script=Latin}/u
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u

export interface PanelLookup {
  word: string
  // The whole source text of the lookup: the surface, or for a Chinese
  // definition the clicked line of it.
  context: string
}

export interface PanelLookupOptions {
  // The text is a dictionary definition: its inline part-of-speech labels are
  // not words, and each of its lines is a context of its own.
  definition?: boolean
}

export const panelLookupAt = (
  text: string,
  start: number,
  end: number,
  { definition = false }: PanelLookupOptions = {}
): PanelLookup | null => {
  const labels: [number, number][] = []
  if (definition) {
    let offset = 0
    for (const part of splitDefinition(text)) {
      if (part.partOfSpeech) labels.push([offset, offset + part.text.length])
      offset += part.text.length
    }
  }
  const eligible = (bounds: WordBounds) =>
    bounds.wordCount === 1 &&
    LATIN.test(bounds.text) &&
    !CJK.test(bounds.text) &&
    !labels.some(([from, to]) => bounds.start < to && bounds.end > from)

  // A caret can touch two words when no space separates them: take the one
  // after it, else the one before it.
  const intervals: [number, number][] =
    start === end
      ? [
          [start, start + 1],
          [start - 1, start],
        ]
      : [[start, end]]
  const hit = intervals
    .map(([from, to]) => snapToWordBounds(text, from, to))
    .find(eligible)
  if (!hit) return null

  const context = definition
    ? text
        .slice(
          text.lastIndexOf('\n', hit.start) + 1,
          `${text}\n`.indexOf('\n', hit.start)
        )
        .trim()
    : text
  return { word: hit.text, context }
}
