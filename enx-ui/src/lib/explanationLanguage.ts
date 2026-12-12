// The explanation language dropdown on the settings page (ADR-129).

import type { ExplanationLanguageView } from '@/types'

// The languages this build understands. The server may hold one it doesn't;
// that selects nothing and is never rewritten.
export const EXPLANATION_LANGUAGES = [
  { value: 'zh-Hans', name: 'Simplified Chinese' },
  { value: 'en', name: 'English' },
] as const

// What the dropdown selects: the value being saved while a save is in flight,
// otherwise what the server acts on. '' for a value this build doesn't know.
export const selectedExplanationLanguage = (
  preference: ExplanationLanguageView,
  saving: string | null
): string => {
  const value = saving ?? preference.effective
  return EXPLANATION_LANGUAGES.some((l) => l.value === value) ? value : ''
}

export const SAVE_FAILED_MESSAGE = "Couldn't save the explanation language."

const recognized = (value: unknown): 'zh-Hans' | 'en' | undefined =>
  EXPLANATION_LANGUAGES.find((l) => l.value === value)?.value

export interface SaveShownLanguageOffer {
  language: 'zh-Hans' | 'en'
  label: string
}

// The "Always explain in …" control on /lookup (ADR-129 Decision 3): offered
// when the language of the definition on screen and the saved preference are
// both recognized and differ. `shown` is the rendered definition's language,
// not the switch's selection; `preference` is `effective` from a fresh read.
export const saveShownLanguageOffer = (
  shown: unknown,
  preference: unknown
): SaveShownLanguageOffer | null => {
  const language = recognized(shown)
  const saved = recognized(preference)
  if (!language || !saved || language === saved) return null
  return {
    language,
    label: `Always explain in ${language === 'en' ? 'English' : 'Chinese'}`,
  }
}
