import { parseThemeRecord, type StoredThemePreference } from './themeRecord'
import { type ThemePreference, parseThemePreference } from './theme'

// The storage edge for the theme preference (ADR-087 Decision 4): the value
// and its save timestamp, in localStorage. The timestamp is written now so a
// preference saved before the extension sync (#1065) already carries one.
export const THEME_PREFERENCE_KEY = 'enx-theme-preference'
export const THEME_SAVED_AT_KEY = 'enx-theme-saved-at'

export type ThemeStore = Pick<Storage, 'getItem' | 'setItem'>

// Site data blocked makes localStorage throw (or be absent): that reads as the
// default, and a save is dropped.
export function readThemePreference(store: ThemeStore | null): ThemePreference {
  try {
    return parseThemePreference(store?.getItem(THEME_PREFERENCE_KEY))
  } catch {
    return parseThemePreference(null)
  }
}

export function readThemeRecord(
  store: ThemeStore | null
): StoredThemePreference {
  const preference = readThemePreference(store)
  try {
    const raw = store?.getItem(THEME_SAVED_AT_KEY)
    const updatedAt = raw?.trim() ? Number(raw) : null
    return (
      parseThemeRecord({ preference, updatedAt }) ?? {
        preference,
        updatedAt: null,
      }
    )
  } catch {
    return { preference, updatedAt: null }
  }
}

export function saveThemePreference(
  store: ThemeStore | null,
  preference: ThemePreference,
  now: number
): void {
  try {
    store?.setItem(THEME_PREFERENCE_KEY, preference)
    store?.setItem(THEME_SAVED_AT_KEY, String(now))
  } catch {
    // Nothing to do: the choice still applies to this page view.
  }
}

// The browser's localStorage, or null where even reading the property throws.
export function browserThemeStore(): ThemeStore | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}
