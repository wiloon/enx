export interface DefinitionPart {
  text: string
  partOfSpeech: boolean
}

export function splitDefinition(text: string): DefinitionPart[] {
  const parts: DefinitionPart[] = []
  // Only labels at the start of a sense, never abbreviations inside prose.
  const labels =
    /(?<=^|[;；\n]\s*)(?:noun|verb|adjective|adverb|pronoun|preposition|conjunction|interjection|article|numeral|auxiliary|adj|adv|pron|prep|conj|interj|intj|int|art|num|aux|vt|vi|v|n|a)\./gi
  let offset = 0
  for (const match of text.matchAll(labels)) {
    if (match.index > offset) {
      parts.push({ text: text.slice(offset, match.index), partOfSpeech: false })
    }
    parts.push({ text: match[0], partOfSpeech: true })
    offset = match.index + match[0].length
  }
  if (offset < text.length) {
    parts.push({ text: text.slice(offset), partOfSpeech: false })
  }
  return parts
}

const posLabels: Record<string, string> = {
  n: 'noun',
  v: 'verb',
  a: 'adj',
  adjective: 'adj',
  adverb: 'adv',
  pronoun: 'pron',
  preposition: 'prep',
  conjunction: 'conj',
  interjection: 'intj',
  interj: 'intj',
  int: 'intj',
  article: 'art',
  numeral: 'num',
  auxiliary: 'aux',
  vt: 'verb',
  vi: 'verb',
}

export function normalizePos(text: string): string {
  const label = text.trim().toLowerCase().replace(/\.$/, '')
  return posLabels[label] ?? label
}

// Map a selection in the displayed Chinese line back to its dictionary text.
// Badge selections have no lookup meaning, even when their labels are words.
export function originalDefinitionRange(
  text: string,
  start: number,
  end: number
): [number, number] | null {
  let displayed = 0
  let delta = 0
  let originalStart = start
  let originalEnd = end
  for (const part of splitDefinition(text)) {
    const length = part.partOfSpeech
      ? normalizePos(part.text).length
      : part.text.length
    const next = displayed + length
    if (part.partOfSpeech) {
      if (start < next && end >= displayed) return null
      delta += part.text.length - length
      if (start >= next) originalStart = start + delta
      if (end >= next) originalEnd = end + delta
    }
    displayed = next
  }
  return [originalStart, originalEnd]
}
