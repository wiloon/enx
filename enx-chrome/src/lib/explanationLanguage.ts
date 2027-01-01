// The explanation language rules (ADR-129). The Options dropdown shows, for a
// given cached copy, read result and save result, the saved preference, which
// lives on the server. The word popover's 中 / EN switch saves nothing: it
// shows the language on screen and keeps a visit language in memory.

import {
  asExplanationLanguage,
  type ExplanationLanguage,
} from '@/lib/assumedExplanationLanguage'
import type {
  PreferencesData,
  PreferencesResult,
} from '@/lib/serverPreferences'

// The languages this version of the extension understands. The server may
// hold one it doesn't; that selects nothing and is never rewritten.
export const EXPLANATION_LANGUAGES = [
  // 中 is the language's own mark (ADR-129), not Chinese UI copy.
  { value: 'zh-Hans', mark: '中', name: 'Simplified Chinese' },
  { value: 'en', mark: 'EN', name: 'English' },
] as const

export const SAVE_FAILED_MESSAGE = "Couldn't save the explanation language."
export const LOAD_FAILED_MESSAGE =
  "Couldn't load the explanation language. Click a word to try again."

export type ExplanationLanguageChange =
  | { explanationLanguage: string; explanationLanguageSwitch?: never }
  | { explanationLanguageSwitch: boolean; explanationLanguage?: never }

export type ExplanationLanguageState = {
  read: 'loading' | 'ready' | 'unavailable' | 'signed-out'
  // What the server last said: the cached copy until the read answers.
  preferences: PreferencesData | null
  // The value being saved, or null when no save is in flight.
  saving: { explanationLanguage?: string; explanationLanguageSwitch?: boolean } | null
  saveFailed: boolean
}

export const openingState = (
  cached: PreferencesData | null
): ExplanationLanguageState => ({
  read: 'loading',
  preferences: cached,
  saving: null,
  saveFailed: false,
})

export const afterRead = (
  state: ExplanationLanguageState,
  result: PreferencesResult
): ExplanationLanguageState =>
  result.ok
    ? { ...state, read: 'ready', preferences: result.data }
    : {
        ...state,
        read: result.reason === 'signed-out' ? 'signed-out' : 'unavailable',
      }

export const saveStarted = (
  state: ExplanationLanguageState,
  change: ExplanationLanguageChange
): ExplanationLanguageState => ({
  ...state,
  saving: change,
  saveFailed: false,
})

// Success shows what the server answered; failure goes back to the stored
// value.
export const afterSave = (
  state: ExplanationLanguageState,
  result: PreferencesResult
): ExplanationLanguageState =>
  result.ok
    ? { ...state, preferences: result.data, saving: null }
    : { ...state, saving: null, saveFailed: true }

export type ExplanationLanguageControl = {
  // null: the value is one this version doesn't know.
  selected: string | null
  disabled: boolean
}

const preferenceControlDisabled = (
  { read, saving }: ExplanationLanguageState,
  editable: boolean
): boolean => read !== 'ready' || saving !== null || !editable

// null means no control at all: signed out, or neither the server nor the
// cache has the preference (an older server).
export const explanationLanguageControl = (
  state: ExplanationLanguageState
): ExplanationLanguageControl | null => {
  const member = state.preferences?.explanationLanguage
  if (state.read === 'signed-out' || !member) return null
  const value = state.saving?.explanationLanguage ?? member.effective
  return {
    selected: EXPLANATION_LANGUAGES.some(l => l.value === value) ? value : null,
    disabled: preferenceControlDisabled(state, member.editable),
  }
}

export const explanationLanguageSwitchControl = (state: ExplanationLanguageState) => {
  const member = state.preferences?.explanationLanguageSwitch
  if (state.read === 'signed-out' || !member) return null
  return {
    checked: state.saving?.explanationLanguageSwitch ?? member.effective,
    disabled: preferenceControlDisabled(state, member.editable),
  }
}

export type SaveShownLanguageOffer = {
  language: ExplanationLanguage
  label: string
  disabled: boolean
}

// The popover's "Always explain in …" control (ADR-129 Decision 3). `shown` is
// the language of the definition on screen: null when none shows, undefined
// for a definition without a language (zh-Hans). Offered only when a server
// read succeeded and the saved preference differs from what is shown; null
// means no control. Unlike explanationLanguageControl, a save in flight does
// not count as the preference, so the offer stays (disabled) during it.
export const saveShownLanguageOffer = (
  { read, preferences, saving }: ExplanationLanguageState,
  shown: unknown
): SaveShownLanguageOffer | null => {
  if (shown === null || read !== 'ready' || !preferences?.explanationLanguage?.editable) return null
  const saved = asExplanationLanguage(preferences?.explanationLanguage?.effective)
  const language = asExplanationLanguage(shown) ?? 'zh-Hans'
  if (!saved || saved === language) return null
  return {
    language,
    label: `Always explain in ${language === 'en' ? 'English' : 'Chinese'}`,
    disabled: saving !== null,
  }
}

// The count answer carries the saved preference. When it differs from the
// definition shown, the shown one is re-read under the preference (ADR-140),
// except under a visit language, where the difference is expected (ADR-129).
export const countedAnswerNeedsReread = (
  countedLanguage: unknown,
  shownLanguage: unknown,
  visitLanguage: ExplanationLanguage | undefined
): boolean => {
  if (visitLanguage) return false
  const counted = asExplanationLanguage(countedLanguage)
  const shown = asExplanationLanguage(shownLanguage) ?? 'zh-Hans'
  return counted !== undefined && counted !== shown
}

// The message field for the page's explanation language: absent without one,
// so the card follows the saved preference (ADR-146 Decision 3).
export const explanationLanguageField = (
  language: ExplanationLanguage | undefined
): { explanationLanguage?: ExplanationLanguage } =>
  language ? { explanationLanguage: language } : {}

// The language the page's popovers open in after a 中 / EN switch (ADR-129).
// Held in the content script's memory: not saved, not shared with other tabs
// or the worker, and kept across a learning-mode re-arm.
export const explanationLanguageSwitchEnabled = (preferences: PreferencesData | null): boolean =>
  preferences?.explanationLanguageSwitch?.effective !== false

export type VisitLanguage = {
  get: () => ExplanationLanguage | undefined
  set: (language: unknown) => boolean
  applyPreferences: (preferences: PreferencesData) => void
  switchEnabled: () => boolean
  clear: () => void
}

// `onChange` hears every accepted set, so the side panel's switch follows the
// popover's (ADR-147).
export const createVisitLanguage = (
  onChange?: (language: ExplanationLanguage | undefined) => void
): VisitLanguage => {
  let current: ExplanationLanguage | undefined
  let enabled = true
  let saved: ExplanationLanguage | undefined
  return {
    get: () => current,
    set: language => {
      const next = asExplanationLanguage(language)
      if (!enabled || !next) return false
      current = next === saved ? undefined : next
      onChange?.(current)
      return true
    },
    applyPreferences: preferences => {
      saved = asExplanationLanguage(preferences.explanationLanguage?.effective)
      const wasEnabled = enabled
      enabled = explanationLanguageSwitchEnabled(preferences)
      const next = enabled
        ? current
        : asExplanationLanguage(preferences.explanationLanguage?.effective)
      if (next === current && wasEnabled === enabled) return
      current = next
      onChange?.(current)
    },
    switchEnabled: () => enabled,
    clear: () => {
      saved = undefined
      if (enabled && current === undefined) return
      enabled = true
      current = undefined
      onChange?.(current)
    },
  }
}

// What the content script answers the side panel about the tab's current
// language (ADR-147). Undefined: not a message about it.
export function answerCurrentLanguageRequest(
  request: { action: 'getCurrentExplanationLanguage' },
  visitLanguage: VisitLanguage
): { explanationLanguage?: ExplanationLanguage; switchEnabled: boolean }
export function answerCurrentLanguageRequest(
  request: {
    action: 'setCurrentExplanationLanguage'
    explanationLanguage?: unknown
  },
  visitLanguage: VisitLanguage
): { success: boolean }
export function answerCurrentLanguageRequest(
  request: { action?: unknown; explanationLanguage?: unknown },
  visitLanguage: VisitLanguage
):
  | { explanationLanguage?: ExplanationLanguage; switchEnabled: boolean }
  | { success: boolean }
  | undefined
export function answerCurrentLanguageRequest(
  request: { action?: unknown; explanationLanguage?: unknown },
  visitLanguage: VisitLanguage
):
  | { explanationLanguage?: ExplanationLanguage; switchEnabled: boolean }
  | { success: boolean }
  | undefined {
  if (request.action === 'getCurrentExplanationLanguage') {
    return {
      ...explanationLanguageField(visitLanguage.get()),
      switchEnabled: visitLanguage.switchEnabled(),
    }
  }
  if (request.action === 'setCurrentExplanationLanguage') {
    return { success: visitLanguage.set(request.explanationLanguage) }
  }
  return undefined
}

// The panel's "this page only" note: the tab's current language differs from
// the saved preference. Either one unknown: no note.
export const showsThisPageOnlyNote = (
  current: ExplanationLanguage | undefined,
  preference: ExplanationLanguage | undefined
): boolean =>
  current !== undefined && preference !== undefined && current !== preference

// The side panel's derived language state from confirmed server preferences
// and the tab's temporary choice. Switching stays unavailable while the server
// policy is unconfirmed, and a confirmed disabled policy uses the saved
// account language regardless of stale tab state.
export const panelExplanationLanguage = (
  state: ExplanationLanguageState,
  tab: {
    current: ExplanationLanguage | undefined
    switchEnabled: boolean | undefined
    initialized: boolean
  },
  // A recovery read has confirmed the server policy and is still waiting for
  // the tab. The previous tab snapshot must not resolve a language or show
  // the switch.
  tabPending = false
) => {
  const preference = asExplanationLanguage(
    state.preferences?.explanationLanguage?.effective
  )
  const policyConfirmed = state.read === 'ready' && state.preferences !== null
  const policyAllowsSwitch =
    policyConfirmed && explanationLanguageSwitchEnabled(state.preferences)
  if (tabPending && policyAllowsSwitch) {
    return { preference, enabled: false, shown: undefined, effective: undefined }
  }
  const enabled = policyAllowsSwitch && tab.switchEnabled !== false
  const shown = (enabled ? tab.current : undefined) ?? preference
  const effective = policyConfirmed
    ? policyAllowsSwitch
      ? tab.initialized
        ? shown
        : undefined
      : preference
    : undefined
  return { preference, enabled, shown, effective }
}
