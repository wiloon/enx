import type { ExplanationLanguage } from './assumedExplanationLanguage'

// The dictionary a user opens to check a word against an authoritative source.
// Cambridge's search redirect lands on the entry and handles phrases, capitals
// and misses (a suggestions page).
const CAMBRIDGE_SEARCH = 'https://dictionary.cambridge.org/search/direct/'

export const externalDictionaryUrl = (
  word: string,
  language?: ExplanationLanguage | null
): string => {
  const dataset = language === 'en' ? 'english' : 'english-chinese-simplified'
  return `${CAMBRIDGE_SEARCH}?datasetsearch=${dataset}&q=${encodeURIComponent(word)}`
}
