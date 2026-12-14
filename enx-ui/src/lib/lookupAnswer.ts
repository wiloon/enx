import type { ApiResponse, ExplanationLanguage, WordData } from '@/types'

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
  | { kind: 'no-answer'; language?: ExplanationLanguage }
  // aiFallback: what the server offers for the miss (ADR-145: only canUse
  // matters here; Auto is ignored). Absent when it offers nothing.
  | {
      kind: 'miss'
      language?: ExplanationLanguage
      aiFallback?: { canUse: boolean }
    }

// The outcome of the AI word request (ADR-045 Decision 10).
export type AiOutcome =
  // message / code / upgrade: a refused recording, as on a hit.
  | {
      kind: 'found'
      word: LookupWord
      message?: string
      code?: string
      upgrade?: true
    }
  // The AI has no definition either.
  | { kind: 'none' }
  | { kind: 'credit' }
  | { kind: 'not-entitled' }
  // message: the server's words, which state a cooldown and when it recovers.
  | { kind: 'rate-limited'; message?: string }
  | { kind: 'unavailable'; message?: string }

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
  if (entry?.Status === 'not_found') {
    const fallback = entry.AIFallback
    return {
      kind: 'miss',
      ...language,
      ...(fallback ? { aiFallback: { canUse: fallback.CanUse === true } } : {}),
    }
  }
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

// Maps the POST /api/dictionary/ai-word response. A found word is read like a
// definition entry, so it carries no dictionary Source.
export const aiWordOutcome = (
  requested: string,
  response: ApiResponse<unknown>
): AiOutcome => {
  if (response.success) {
    const body = response.data as { found?: boolean; word?: object } | undefined
    if (!body?.found || !body.word) return { kind: 'none' }
    const answer = lookupAnswer(requested, [
      { ...body.word, Source: undefined, Status: 'found' },
    ])
    return answer.kind === 'result'
      ? { kind: 'found', word: answer.word }
      : { kind: 'none' }
  }
  const message = response.error ? { message: response.error } : {}
  switch (response.status) {
    case 402:
      return { kind: 'credit' }
    case 403:
      return { kind: 'not-entitled' }
    case 429:
      return { kind: 'rate-limited', ...message }
    default:
      return {
        kind: 'unavailable',
        ...(response.status === 502 ? message : {}),
      }
  }
}

export const shownLookupSource = (
  source: string | undefined
): 'local' | 'ecdict' | null =>
  source === 'local' || source === 'ecdict' ? source : null
