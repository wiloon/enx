// ADR-095: a click-to-lookup in a browser that never signed in. One request
// per lookup to the anonymous endpoint, with the device id and no account
// token; the popup shows the dictionary definition only.

import type { createStore } from 'jotai'
import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import { entryToWordData } from '@/lib/dictionaryEntries'
import { LOOKUP_FAILED_MESSAGE } from '@/lib/extensionContext'
import { showSignedOut } from '@/lib/signedOut'
import {
  anonymousMissLanguageAtom,
  anonymousNoticeAtom,
  currentWordAtom,
  errorAtom,
  isTranslatingAtom,
  signedOutAtom,
} from '@/store/atoms'
import type { WordData } from '@/types'

export const ANONYMOUS_ENTRY_PATH = '/api/anonymous/dictionary/entry'
export const ANONYMOUS_DEVICE_ID_HEADER = 'X-Enx-Device-Id'

export const ANONYMOUS_SAVE_PROMPT = 'Sign in to unlock more features.'
// Sentence translation, phrase lookup and hover translation need an
// account. The reader never signed in, so this is not the signed-out notice.
export const ANONYMOUS_SENTENCE_PROMPT =
  'Sign in to translate sentences and phrases.'
export const ANONYMOUS_NOT_FOUND_MESSAGE =
  'No definition found. Sign in to get an AI explanation.'
const ANONYMOUS_LIMIT_FALLBACK =
  "You've reached today's limit for lookups without an account. Sign in to keep going."
const ANONYMOUS_LOOKUP_FAILED = "Couldn't look this word up. Please try again."

export type AnonymousLookup =
  | { outcome: 'found'; ecp: WordData }
  // The language the miss was answered in (ADR-129), so the switch keeps it.
  | { outcome: 'not-found'; language?: ExplanationLanguage }
  | { outcome: 'limit-reached'; message: string }
  | { outcome: 'switched-off' }
  | { outcome: 'failed'; error: string }

export interface AnonymousLookupDeps {
  fetch: typeof fetch
  apiBaseUrl: string
  deviceId: () => Promise<string>
}

const readJson = async (
  response: Response
): Promise<Record<string, unknown>> => {
  try {
    const body = await response.json()
    return body && typeof body === 'object' ? body : {}
  } catch {
    return {}
  }
}

export async function lookUpAnonymously(
  word: string,
  deps: AnonymousLookupDeps,
  // Absent: the server infers the language from the browser (ADR-129).
  language?: ExplanationLanguage
): Promise<AnonymousLookup> {
  const requested = word.trim()
  let response: Response
  try {
    response = await deps.fetch(`${deps.apiBaseUrl}${ANONYMOUS_ENTRY_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [ANONYMOUS_DEVICE_ID_HEADER]: await deps.deviceId(),
      },
      body: JSON.stringify({
        word: requested,
        ...(language ? { explanationLanguage: language } : {}),
      }),
    })
  } catch {
    return { outcome: 'failed', error: ANONYMOUS_LOOKUP_FAILED }
  }

  const body = await readJson(response)
  const message = typeof body.message === 'string' ? body.message : undefined
  if (response.status === 403) return { outcome: 'switched-off' }
  if (
    response.status === 429 &&
    body.code === 'anonymous_lookup_limit_exceeded'
  ) {
    return {
      outcome: 'limit-reached',
      message: message ?? ANONYMOUS_LIMIT_FALLBACK,
    }
  }
  if (!response.ok) {
    return { outcome: 'failed', error: message ?? ANONYMOUS_LOOKUP_FAILED }
  }
  if (body.Status === 'not_found') {
    const missLanguage = asExplanationLanguage(body.ExplanationLanguage)
    return {
      outcome: 'not-found',
      ...(missLanguage ? { language: missLanguage } : {}),
    }
  }
  const found = body.Status === 'found' && entryToWordData(requested, body)
  if (!found) return { outcome: 'failed', error: ANONYMOUS_LOOKUP_FAILED }
  // No id: nothing is counted, marked known or kept for this word.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { Id, ...ecp } = found
  return { outcome: 'found', ecp }
}

type Store = ReturnType<typeof createStore>

// The open popup's state for an anonymous lookup's outcome.
export const showAnonymousLookup = (
  store: Store,
  result: AnonymousLookup
): void => {
  if (result.outcome === 'switched-off') {
    showSignedOut(store)
    return
  }
  store.set(isTranslatingAtom, false)
  switch (result.outcome) {
    case 'found':
      store.set(anonymousMissLanguageAtom, null)
      store.set(currentWordAtom, result.ecp)
      store.set(anonymousNoticeAtom, ANONYMOUS_SAVE_PROMPT)
      return
    case 'not-found':
      store.set(anonymousMissLanguageAtom, result.language ?? null)
      store.set(currentWordAtom, null)
      store.set(anonymousNoticeAtom, ANONYMOUS_NOT_FOUND_MESSAGE)
      return
    case 'limit-reached':
      store.set(anonymousMissLanguageAtom, null)
      store.set(currentWordAtom, null)
      store.set(anonymousNoticeAtom, result.message)
      return
    case 'failed':
      store.set(anonymousMissLanguageAtom, null)
      store.set(currentWordAtom, null)
      store.set(errorAtom, result.error)
  }
}

export interface AnonymousClickDeps {
  store: Store
  // The one getAnonymousEntry request of this click.
  get: (word: string, language?: ExplanationLanguage) => Promise<unknown>
  // False once the popup was closed or replaced.
  isCurrent: () => boolean
  // A successful lookup: the welcome page reads this on enx-ui only.
  onFound: () => void
}

// One click in anonymous mode (ADR-095 Decisions 3 and 9): one request, shown
// only in the popup that asked, never cached, counted or sent to the panel.
export async function runAnonymousClick(
  word: string,
  deps: AnonymousClickDeps,
  language?: ExplanationLanguage
): Promise<void> {
  const response = (await deps.get(word.trim(), language)) as
    | AnonymousLookup
    | undefined
  if (!deps.isCurrent()) return
  const result: AnonymousLookup =
    response && 'outcome' in response
      ? response
      : { outcome: 'failed', error: LOOKUP_FAILED_MESSAGE }
  showAnonymousLookup(deps.store, result)
  if (result.outcome === 'found') deps.onFound()
}

// A dictionary translation click can keep a completed anonymous result.
// Standalone sentence, phrase and hover triggers use the warning view.
export const showAnonymousSentencePrompt = (
  store: Store,
  fromDictionary = false
): void => {
  if (
    fromDictionary &&
    store.get(currentWordAtom) &&
    !store.get(isTranslatingAtom) &&
    !store.get(errorAtom) &&
    store.get(anonymousNoticeAtom)
  ) {
    store.set(anonymousNoticeAtom, ANONYMOUS_SENTENCE_PROMPT)
    return
  }
  showSignedOut(store)
  store.set(signedOutAtom, false)
  store.set(anonymousNoticeAtom, ANONYMOUS_SENTENCE_PROMPT)
}
