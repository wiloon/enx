// The AI word fallback as the extension sees it (ADR-045). When a lookup finds
// nothing, the server says what it offers (WordData.AIFallback); this file
// sends the second request, maps its outcome, and handles the one-time notice
// that the word is sent to an AI provider.

import { config } from '@/config/env'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import { fetchPreferences, updatePreferences } from '@/lib/serverPreferences'
import { sendMessageToBackground } from '@/services/api'
import type { BackgroundResponse, WordData } from '@/types'

export type AiLookupOutcome =
  | { kind: 'found'; word: WordData }
  // The AI has no definition for it.
  | { kind: 'none' }
  | { kind: 'session-expired' }
  // enx-api refused a fresh token while Clerk holds the session (#686).
  | { kind: 'session-unverified' }
  | {
      kind: 'error'
      reason: 'credit' | 'rate-limited' | 'not-entitled' | 'unavailable'
      // The server's own words, kept for a 429 (the AI lookup's rate limit or
      // the sign-up trial's daily limit, ADR-048) and for a 502 (whether ENX or
      // the AI service failed, #1153).
      message?: string
    }

// Defines `word` with AI. Only the word is sent -- never the sentence or the
// page (the server accepts nothing else). The request cannot be cancelled: once
// sent it is billed and cached however the popover is used afterwards.
// `explanationLanguage` is the page's visit language (ADR-129), sent as the
// request-level language; without it the server uses the saved preference.
export const lookupWithAi = async (
  word: string,
  explanationLanguage?: ExplanationLanguage
): Promise<AiLookupOutcome> => {
  let response: BackgroundResponse | undefined
  try {
    response = await sendMessageToBackground({
      type: 'defineWordWithAI',
      word,
      ...(explanationLanguage ? { explanationLanguage } : {}),
    })
  } catch {
    return { kind: 'error', reason: 'unavailable' }
  }

  if (response?.sessionExpired) return { kind: 'session-expired' }
  if (response?.sessionUnverified) return { kind: 'session-unverified' }

  if (response?.success) {
    const body = response.data as
      { found?: boolean; word?: WordData } | undefined
    return body?.found && body.word
      ? { kind: 'found', word: body.word }
      : { kind: 'none' }
  }

  switch (response?.status) {
    case 402:
      return { kind: 'error', reason: 'credit' }
    case 429:
      return response.error
        ? { kind: 'error', reason: 'rate-limited', message: response.error }
        : { kind: 'error', reason: 'rate-limited' }
    case 403:
      return { kind: 'error', reason: 'not-entitled' }
    case 502:
      return response.error
        ? { kind: 'error', reason: 'unavailable', message: response.error }
        : { kind: 'error', reason: 'unavailable' }
    default:
      return { kind: 'error', reason: 'unavailable' }
  }
}

// enx-ui's billing page, opened in a new tab. `src` says which button sent the
// user, for conversion stats; it never carries the word.
export const billingUrl = (src: 'lookup-miss' | 'ai-credit'): string =>
  `${config.frontendBaseUrl}/billing?src=${src}`

// Whether the one-time notice has been seen is stored on the server, so it is
// shown once per account, not once per device. This device remembers a "seen"
// answer locally so a page load does not have to ask again.
export const AI_NOTICE_SEEN_KEY = 'enx-ai-notice-seen'

export const shouldShowAiNotice = async (): Promise<boolean> => {
  try {
    const local = await chrome.storage.local.get<{
      [AI_NOTICE_SEEN_KEY]?: boolean
    }>(AI_NOTICE_SEEN_KEY)
    if (local[AI_NOTICE_SEEN_KEY]) return false
  } catch (error) {
    console.warn('[ENX] could not read the AI notice flag:', error)
  }

  const result = await fetchPreferences()
  if (result.ok && result.data.aiWordFallbackNoticeAck.effective) {
    await rememberNoticeSeen()
    return false
  }
  // Not yet seen -- or the server could not be asked, in which case showing it
  // once more is better than not showing it.
  return true
}

// Records on the server (and on this device) that the notice was shown.
export const acknowledgeAiNotice = async (): Promise<void> => {
  await rememberNoticeSeen()
  await updatePreferences({ aiWordFallbackNoticeAck: true })
}

const rememberNoticeSeen = async (): Promise<void> => {
  try {
    await chrome.storage.local.set({ [AI_NOTICE_SEEN_KEY]: true })
  } catch (error) {
    console.warn('[ENX] could not store the AI notice flag:', error)
  }
}

// "Stop using AI automatically": turns the server-side switch off. Returns
// whether the save is confirmed, including when the write response was lost.
export const stopAutomaticAiLookup = async (): Promise<boolean> => {
  const saved = await updatePreferences({ aiWordFallback: false })
  if (saved.ok) return true
  const fresh = await fetchPreferences()
  return fresh.ok && fresh.data.aiWordFallback.value === false
}
