// User preferences kept in chrome.storage.local, read from the content
// script, popup and options page alike (ADR-011 Decision 3 / D1).

import { parseThemePreference } from '@/lib/theme'
import type { ThemePreference } from '@/lib/theme'
import {
  parseThemeRecord,
  untouchedTheme,
  type StoredThemePreference,
} from '@/lib/themeRecord'
import { sendMessageToBackground } from '@/services/api'

export const WORD_HIGHLIGHT_KEY = 'enx-word-highlight-enabled'

// Whether "highlight vocabulary while reading" is on. Absent = on.
export const getWordHighlightEnabled = async (): Promise<boolean> => {
  try {
    const result = await chrome.storage.local.get<{
      [WORD_HIGHLIGHT_KEY]?: boolean
    }>(WORD_HIGHLIGHT_KEY)
    return result[WORD_HIGHLIGHT_KEY] ?? true
  } catch (error) {
    console.warn(
      '[ENX Config] failed to read word-highlight preference:',
      error
    )
    return true
  }
}

export const setWordHighlightEnabled = async (
  enabled: boolean
): Promise<void> => {
  try {
    await chrome.storage.local.set({ [WORD_HIGHLIGHT_KEY]: enabled })
  } catch (error) {
    console.error(
      '[ENX Config] failed to save word-highlight preference:',
      error
    )
  }
}

export const ARTICLE_CHOICE_SHARING_KEY = 'enx-article-choice-sharing'

// Whether confirmed article choices are shared (ADR-073 decision 5). Absent =
// not answered yet: nothing is shared and the popup asks before picking.
// Errors propagate, so an answer is never assumed to have been saved.
export const getArticleChoiceSharing = async (): Promise<boolean | null> => {
  const result = await chrome.storage.local.get<{
    [ARTICLE_CHOICE_SHARING_KEY]?: boolean
  }>(ARTICLE_CHOICE_SHARING_KEY)
  const value = result?.[ARTICLE_CHOICE_SHARING_KEY]
  return typeof value === 'boolean' ? value : null
}

export const setArticleChoiceSharing = async (share: boolean): Promise<void> =>
  chrome.storage.local.set({ [ARTICLE_CHOICE_SHARING_KEY]: share })

// Fires whenever the preference changes (in this tab or another surface).
// Returns an unsubscribe function.
export const onWordHighlightEnabledChange = (
  handler: (enabled: boolean) => void
): (() => void) => {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ) => {
    if (areaName === 'local' && WORD_HIGHLIGHT_KEY in changes) {
      handler(
        (changes[WORD_HIGHLIGHT_KEY].newValue as boolean | undefined) ?? true
      )
    }
  }
  chrome.storage.onChanged.addListener(listener)
  return () => chrome.storage.onChanged.removeListener(listener)
}

// Theme preference (ADR-087): {preference, updatedAt}, local only. updatedAt
// is epoch ms and lets the newer of the website's and the extension's value
// win. Absent means `system` with no timestamp.
export const THEME_PREFERENCE_KEY = 'enx-theme-preference'

const parseStoredTheme = (raw: unknown): StoredThemePreference => {
  const value = (raw ?? {}) as { preference?: unknown; updatedAt?: unknown }
  return {
    preference: parseThemePreference(value.preference),
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : null,
  }
}

export const getStoredThemePreference =
  async (): Promise<StoredThemePreference> => {
    try {
      const result = await chrome.storage.local.get<{
        [THEME_PREFERENCE_KEY]?: unknown
      }>(THEME_PREFERENCE_KEY)
      return parseStoredTheme(result[THEME_PREFERENCE_KEY])
    } catch (error) {
      console.warn('[ENX Config] failed to read theme preference:', error)
      return parseStoredTheme(undefined)
    }
  }

// Synchronization must distinguish a missing record from a failed read.
export const readThemePreference = async (): Promise<StoredThemePreference> => {
  const result = await chrome.storage.local.get(THEME_PREFERENCE_KEY)
  const raw = result[THEME_PREFERENCE_KEY]
  if (raw === undefined) return untouchedTheme
  const record = parseThemeRecord(raw)
  if (!record) throw new Error('Invalid stored theme preference')
  return record
}

export const setStoredThemePreference = async (
  preference: ThemePreference,
  updatedAt: number = Date.now()
): Promise<StoredThemePreference> => {
  const reply = await sendMessageToBackground({
    type: 'setThemePreference',
    record: { preference, updatedAt },
  })
  const record = reply?.success === true ? parseThemeRecord(reply.record) : null
  if (!record) throw new Error('Failed to save theme preference')
  return record
}

export const onThemePreferenceChange = (
  handler: (preference: ThemePreference) => void
): (() => void) => {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ) => {
    if (areaName === 'local' && THEME_PREFERENCE_KEY in changes) {
      handler(
        parseStoredTheme(changes[THEME_PREFERENCE_KEY].newValue).preference
      )
    }
  }
  chrome.storage.onChanged.addListener(listener)
  return () => chrome.storage.onChanged.removeListener(listener)
}

// Hover sentence-translate button (ADR-068). Local only. The button is off
// unless the user turns it on: showing it on every hovered sentence distracts
// readers, and the hold-a-key mode that would make it quiet (#1127) is not
// built yet. The wash defaults on and only applies while the button is on.
export const HOVER_SENTENCE_TRANSLATE_KEY = 'enx-hover-sentence-translate-enabled'
export const HOVER_SENTENCE_SHADE_KEY = 'enx-hover-sentence-shade-enabled'

const readLocalBool = async (
  key: string,
  fallback: boolean
): Promise<boolean> => {
  try {
    const result = await chrome.storage.local.get<{ [k: string]: boolean }>(key)
    return result[key] ?? fallback
  } catch (error) {
    console.warn(`[ENX Config] failed to read ${key}:`, error)
    return fallback
  }
}

const writeLocalBool = async (key: string, value: boolean): Promise<void> => {
  try {
    await chrome.storage.local.set({ [key]: value })
  } catch (error) {
    console.error(`[ENX Config] failed to save ${key}:`, error)
  }
}

const onLocalBoolChange = (
  key: string,
  handler: (enabled: boolean) => void,
  fallback = true
): (() => void) => {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ) => {
    if (areaName === 'local' && key in changes) {
      handler((changes[key].newValue as boolean | undefined) ?? fallback)
    }
  }
  chrome.storage.onChanged.addListener(listener)
  return () => chrome.storage.onChanged.removeListener(listener)
}

export const getHoverSentenceTranslateEnabled = (): Promise<boolean> =>
  readLocalBool(HOVER_SENTENCE_TRANSLATE_KEY, false)

export const setHoverSentenceTranslateEnabled = (
  enabled: boolean
): Promise<void> => writeLocalBool(HOVER_SENTENCE_TRANSLATE_KEY, enabled)

export const onHoverSentenceTranslateEnabledChange = (
  handler: (enabled: boolean) => void
): (() => void) =>
  onLocalBoolChange(HOVER_SENTENCE_TRANSLATE_KEY, handler, false)

export const getHoverSentenceShadeEnabled = (): Promise<boolean> =>
  readLocalBool(HOVER_SENTENCE_SHADE_KEY, true)

export const setHoverSentenceShadeEnabled = (
  enabled: boolean
): Promise<void> => writeLocalBool(HOVER_SENTENCE_SHADE_KEY, enabled)

export const onHoverSentenceShadeEnabledChange = (
  handler: (enabled: boolean) => void
): (() => void) => onLocalBoolChange(HOVER_SENTENCE_SHADE_KEY, handler)
