import type { ExplanationLanguage, WordData } from '@/types'

// Definition reads carry no user state; only the recording response supplies it.
export type LookupWord = Omit<WordData, 'LoadCount' | 'Known'> &
  Partial<Pick<WordData, 'LoadCount' | 'Known'>>
export type LookupAnswer =
  | {
      kind: 'result'
      word: LookupWord
      message?: string
      code?: string
      upgrade?: true
    }
  // language: the explanation language the entry names, if it names one. A
  // result carries it on its word.
  | { kind: 'miss' | 'no-answer'; language?: ExplanationLanguage }

// Only a quota refusal for a confirmed free-tier user earns the upgrade link;
// a rate limit (too_many_requests) or a subscriber never does.
export const offersPlans = (e: { code?: string; upgrade?: true }): boolean =>
  e.code === 'lookup_quota_exceeded' && e.upgrade === true

export const lookupAnswer = (
  requested: string,
  data: unknown
): LookupAnswer => {
  const entry = Array.isArray(data) ? data[0] : undefined
  const language = entry?.ExplanationLanguage
    ? { language: entry.ExplanationLanguage }
    : {}
  if (entry?.Status === 'not_found') return { kind: 'miss', ...language }
  if (entry?.Status !== 'found') return { kind: 'no-answer', ...language }
  return {
    kind: 'result',
    word: {
      Id: entry.Id ?? '',
      Key: requested,
      English: entry.English || requested,
      Pronunciation: entry.Pronunciation ?? '',
      Chinese: entry.Chinese ?? '',
      WordType: entry.WordType ?? 0,
      Source: entry.Source,
      ...(entry.ExplanationLanguage
        ? { ExplanationLanguage: entry.ExplanationLanguage }
        : {}),
      ...(entry.Senses ? { Senses: entry.Senses } : {}),
      ...(entry.LemmaNote ? { LemmaNote: entry.LemmaNote } : {}),
      ...(entry.Lemma ? { Lemma: entry.Lemma } : {}),
      ...(entry.PronunciationUS
        ? { PronunciationUS: entry.PronunciationUS }
        : {}),
      ...(entry.PronunciationUK
        ? { PronunciationUK: entry.PronunciationUK }
        : {}),
    },
  }
}

export const shownLookupSource = (
  source: string | undefined
): 'local' | 'ecdict' | null =>
  source === 'local' || source === 'ecdict' ? source : null
