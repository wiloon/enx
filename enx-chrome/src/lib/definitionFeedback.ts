// The rules of a definition report (ADR-076 Decision 9): what the user saw,
// when the report can be sent, and the submission. Pure: the caller passes
// the senses on screen, the tab URL, the app version and the browser name.

import {
  feedbackRemaining,
  isFeedbackBlank,
  type PageFeedbackContext,
} from '@/lib/feedback'
import type { Sense, WordData } from '@/types'

/** Where a signed-out user is sent to report a definition. */
export const SUPPORT_EMAIL = 'support@catglish.com'

// Mirrors the limit enx-api defines for details.definition (#1352).
export const DEFINITION_SNAPSHOT_MAX_LENGTH = 4000

export type DefinitionReportCategory =
  | 'wrong_meaning'
  | 'wrong_language'
  | 'other'

type ExplanationLanguage = 'zh-Hans' | 'en'

const explanationLanguageOf = (word: WordData): ExplanationLanguage =>
  word.ExplanationLanguage ?? 'zh-Hans'

const senseLine = ({ pos, gloss, example }: Sense) =>
  `${pos} ${gloss}${example ? ` — ${example}` : ''}`

/** The definition as shown: the Chinese text, or the passed senses. */
export function definitionSnapshot(word: WordData, senses: Sense[]): string {
  const shown =
    explanationLanguageOf(word) === 'en'
      ? senses.map(senseLine).join('\n')
      : word.Chinese
  return [...shown].slice(0, DEFINITION_SNAPSHOT_MAX_LENGTH).join('')
}

/** A report can be sent with a category or some text; the text has a cap. */
export function canSendDefinitionReport({
  category,
  text,
}: {
  category?: DefinitionReportCategory
  text: string
}): boolean {
  if (feedbackRemaining(text) < 0) return false
  return category !== undefined || !isFeedbackBlank(text)
}

export interface DefinitionSubmission {
  kind: 'definition'
  text: string
  url: string
  details: {
    word: string
    wordId?: string
    origin?: NonNullable<WordData['Origin']>
    explanationLanguage: ExplanationLanguage
    definition: string
    category?: DefinitionReportCategory
  }
  context: PageFeedbackContext & { appVersion: string; browser: string }
}

export function buildDefinitionSubmission({
  word,
  senses,
  category,
  text,
  url,
  appVersion,
  browser,
  page,
}: {
  word: WordData
  senses: Sense[]
  category?: DefinitionReportCategory
  text: string
  url: string
  appVersion: string
  browser: string
  page: PageFeedbackContext
}): DefinitionSubmission {
  return {
    kind: 'definition',
    text: text.trim(),
    url,
    details: {
      word: word.English,
      ...(word.Id ? { wordId: word.Id } : {}),
      ...(word.Origin ? { origin: word.Origin } : {}),
      explanationLanguage: explanationLanguageOf(word),
      definition: definitionSnapshot(word, senses),
      ...(category ? { category } : {}),
    },
    context: { appVersion, browser, ...page },
  }
}
