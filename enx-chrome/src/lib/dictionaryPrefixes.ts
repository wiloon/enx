// These dictionary entries share their spelling with standalone words.
// Keep this list in sync with enx-api/dictionary/wordform/wordform.go.
export const DICTIONARY_PREFIX_KEYS = [
  'pre-',
  'post-',
  'non-',
  'anti-',
] as const

export const isDictionaryPrefixKey = (key: string): boolean =>
  DICTIONARY_PREFIX_KEYS.some(prefix => prefix === key)

// An en dash attaches the prefix to a phrase while leaving its range intact.
export const wordBeforeEnDash = (
  word: string,
  text: string,
  end: number
): string =>
  text[end] === '–' &&
  isDictionaryPrefixKey(`${word.toLowerCase()}-`) &&
  /^\p{L}/u.test(text.slice(end + 1, end + 3))
    ? `${word}-`
    : word
