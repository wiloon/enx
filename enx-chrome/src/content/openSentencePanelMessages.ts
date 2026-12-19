import { explanationLanguageField } from '@/lib/explanationLanguage'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import type { sentenceWordStates } from '@/lib/wordHighlight'

// The `openSentencePanel` messages the page sends. Each carries the visit's
// explanation language only when the page has one (ADR-146 Decision 3).

import type { SentenceSource } from '@/types'

type WordStates = ReturnType<typeof sentenceWordStates>

// Hover button and drag-select translation share this shape.
export const sentenceTranslationMessage = (
  sentence: string,
  wordStates: WordStates,
  visitLanguage: ExplanationLanguage | undefined,
  source?: SentenceSource
) => ({
  type: 'openSentencePanel' as const,
  word: '',
  sentence,
  wordStates,
  ...(source ? { source } : {}),
  ...explanationLanguageField(visitLanguage),
})

export const phraseLookupMessage = (
  phrase: string,
  sentence: string,
  visitLanguage: ExplanationLanguage | undefined
) => ({
  type: 'openSentencePanel' as const,
  word: '',
  phrase,
  sentence,
  ...explanationLanguageField(visitLanguage),
})
