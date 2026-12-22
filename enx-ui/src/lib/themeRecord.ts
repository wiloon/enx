// A copy of enx-chrome/src/lib/themeRecord.ts; change both together.

import type { ThemePreference } from './theme'

export interface StoredThemePreference {
  preference: ThemePreference
  updatedAt: number | null
}

export const untouchedTheme: StoredThemePreference = {
  preference: 'system',
  updatedAt: null,
}

export function parseThemeRecord(raw: unknown): StoredThemePreference | null {
  if (!raw || typeof raw !== 'object') return null
  const { preference, updatedAt } = raw as Partial<StoredThemePreference>
  if (
    preference !== 'light' &&
    preference !== 'dark' &&
    preference !== 'system'
  )
    return null
  if (updatedAt === null && preference === 'system') return untouchedTheme
  if (
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    updatedAt < 0
  )
    return null
  return { preference, updatedAt }
}

export function newerTheme(
  current: StoredThemePreference,
  incoming: StoredThemePreference
): StoredThemePreference {
  return incoming.updatedAt !== null &&
    (current.updatedAt === null || incoming.updatedAt > current.updatedAt)
    ? incoming
    : current
}
