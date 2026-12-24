// Per-user settings that live on the server (ADR-044), so the extension, the
// website and the server all agree. The session token lives in the background
// worker, so every call goes through it (background.ts: getPreferences /
// updatePreferences).
//
// What the server last said is also kept in chrome.storage.local -- for
// display only. The server decides what happens; the copy just lets the
// options page show something when the API can't be reached.

import { sendMessageToBackground } from '@/services/api'
import type { BackgroundRequest } from '@/lib/messageContract'

// Mirrors GET/PUT /api/me/preferences. `value` is the user's explicit choice
// (null = unset); `effective` is what the server acts on, with the default and
// the user's entitlement applied -- show it, never recompute it; `editable` is
// whether the user may change it.
export type PreferenceView = {
  value: boolean | null
  effective: boolean
  editable: boolean
}

export type PreferenceKey = 'aiWordFallback' | 'aiWordFallbackNoticeAck'

// The enum preference (ADR-129). Plain strings: the server may
// hold a value this version doesn't know.
export type ExplanationLanguageView = {
  value: string | null
  effective: string
  editable: boolean
}

export type PreferencesData = Record<PreferenceKey, PreferenceView> & {
  // Missing from an older server's response or an older cached copy.
  explanationLanguage?: ExplanationLanguageView
  sentenceSpanPairs?: PreferenceView
  explanationLanguageSwitch?: PreferenceView
}

// null returns a key to its default.
export type PreferenceChanges = Partial<
  Record<PreferenceKey | 'sentenceSpanPairs' | 'explanationLanguageSwitch', boolean | null>
> & { explanationLanguage?: string | null }

export type PreferencesResult =
  | { ok: true; data: PreferencesData }
  // 'signed-out': there is no usable session; 'unavailable': anything else
  // (API unreachable, an error response, an unexpected body).
  | { ok: false; reason: 'signed-out' | 'unavailable'; error: string }

export const PREFERENCES_CACHE_KEY = 'enx-server-preferences-cache'

type BackgroundResponse = {
  success?: boolean
  data?: unknown
  error?: string
  sessionExpired?: boolean
}

const isView = (v: unknown): v is PreferenceView => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    (o.value === null || typeof o.value === 'boolean') &&
    typeof o.effective === 'boolean' &&
    typeof o.editable === 'boolean'
  )
}

export const isPreferences = (d: unknown): d is PreferencesData => {
  if (!d || typeof d !== 'object') return false
  const o = d as Record<string, unknown>
  const language = o.explanationLanguage as ExplanationLanguageView | undefined
  return isView(o.aiWordFallback) && isView(o.aiWordFallbackNoticeAck) &&
    (o.sentenceSpanPairs === undefined || isView(o.sentenceSpanPairs)) &&
    (o.explanationLanguageSwitch === undefined || isView(o.explanationLanguageSwitch)) &&
    (language === undefined || (!!language &&
      (language.value === null || typeof language.value === 'string') &&
      typeof language.effective === 'string' && typeof language.editable === 'boolean'))
}

type CachedPreferences = { owner: string; data: PreferencesData }

const asCachedPreferences = (value: unknown): CachedPreferences | null => {
  const cached = value as CachedPreferences | undefined
  return cached && typeof cached.owner === 'string' && cached.owner && isPreferences(cached.data)
    ? cached : null
}

export const preferencesForOwner = (value: unknown, owner: string | null) => {
  const cached = asCachedPreferences(value)
  return cached && cached.owner === owner ? cached.data : null
}

export const publishPreferences = async (owner: string, data: PreferencesData) => {
  try {
    await chrome.storage.local.set({ [PREFERENCES_CACHE_KEY]: { owner, data } })
  } catch (error) {
    console.warn('[ENX Config] failed to cache server preferences:', error)
  }
}

const toResult = async (
  request: Promise<BackgroundResponse | undefined>
): Promise<PreferencesResult> => {
  let response: BackgroundResponse | undefined
  try {
    response = await request
  } catch (error) {
    return {
      ok: false,
      reason: 'unavailable',
      error: error instanceof Error ? error.message : 'Request failed',
    }
  }
  if (response?.sessionExpired) {
    return {
      ok: false,
      reason: 'signed-out',
      error: response.error || 'Not signed in',
    }
  }
  if (!response?.success) {
    return {
      ok: false,
      reason: 'unavailable',
      error: response?.error || 'Could not reach the server',
    }
  }
  if (!isPreferences(response.data)) {
    return {
      ok: false,
      reason: 'unavailable',
      error: 'The server sent an unexpected response',
    }
  }
  return { ok: true, data: response.data }
}

type SendPreferenceRead = (
  message: Extract<BackgroundRequest, { type: 'getPreferences' }>
) => Promise<BackgroundResponse | undefined>

export const fetchPreferences = (
  // Retained for callers that also fence their own UI updates.
  _isCurrent?: () => boolean,
  send: SendPreferenceRead = sendMessageToBackground
): Promise<PreferencesResult> => toResult(send({ type: 'getPreferences' }))

export const refreshPreferences = (): Promise<PreferencesResult> =>
  toResult(sendMessageToBackground({ type: 'getPreferences', fresh: true }))

export const updatePreferences = (changes: PreferenceChanges): Promise<PreferencesResult> =>
  toResult(sendMessageToBackground({ type: 'updatePreferences', changes }))

const validateCachedPreferences = async (value: unknown) => {
  const cached = asCachedPreferences(value)
  if (!cached) return null
  try {
    const account = await sendMessageToBackground({ type: 'learningAccess' })
    return preferencesForOwner(cached, account?.access === 'signed-in' ? account.subject ?? null : null)
  } catch {
    return null
  }
}

const isAccountInvalidation = (message: { action?: string }) =>
  ['accountInvalidated', 'accountChanged', 'sessionExpired'].includes(message.action ?? '')

// The last preferences the server returned on this device, or null.
export const readCachedPreferences =
  async (isCurrent?: () => boolean): Promise<PreferencesData | null> => {
    let invalidated = false
    const invalidate = (message: { action?: string }) => {
      if (isAccountInvalidation(message)) invalidated = true
    }
    // A mounted subscriber can supply its existing account fence.
    if (!isCurrent) chrome.runtime.onMessage.addListener(invalidate)
    try {
      const result = await chrome.storage.local.get<{
        [PREFERENCES_CACHE_KEY]?: unknown
      }>(PREFERENCES_CACHE_KEY)
      const cached = result[PREFERENCES_CACHE_KEY]
      const preferences = await validateCachedPreferences(cached)
      return (isCurrent?.() ?? !invalidated) ? preferences : null
    } catch (error) {
      console.warn('[ENX Config] failed to read cached preferences:', error)
      return null
    } finally {
      if (!isCurrent) chrome.runtime.onMessage.removeListener(invalidate)
    }
  }

// Observe the confirmed snapshots written by preference reads and saves.
export const watchCachedPreferences = (
  onChange: (preferences: PreferencesData | null) => void,
  onInvalidated = () => onChange(null)
) => {
  let revision = 0
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local' || !changes[PREFERENCES_CACHE_KEY]) return
    const requested = ++revision
    void validateCachedPreferences(changes[PREFERENCES_CACHE_KEY].newValue).then(preferences => {
      if (revision === requested) onChange(preferences)
    })
  }
  const invalidate = (message: { action?: string }) => {
    if (isAccountInvalidation(message)) {
      revision++
      onInvalidated()
    }
  }
  chrome.storage.onChanged.addListener(listener)
  chrome.runtime.onMessage.addListener(invalidate)
  return () => {
    revision++
    chrome.storage.onChanged.removeListener(listener)
    chrome.runtime.onMessage.removeListener(invalidate)
  }
}
