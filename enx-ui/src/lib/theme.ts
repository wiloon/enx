// A copy of enx-chrome/src/lib/theme.ts (enx-ui cannot import from the
// extension); change both together.

// The theme preference and how it resolves (ADR-087 Decisions 2 and 7). Pure:
// reading storage, `matchMedia` and the `.dark` class live at the edges.

export type ThemePreference = 'light' | 'dark' | 'system'
export type Theme = 'light' | 'dark'

export const THEME_PREFERENCES: readonly ThemePreference[] = [
  'light',
  'dark',
  'system',
]

export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system'

// An unknown, missing or corrupt stored value counts as `system`.
export function parseThemePreference(raw: unknown): ThemePreference {
  for (const preference of THEME_PREFERENCES) {
    if (preference === raw) return preference
  }
  return DEFAULT_THEME_PREFERENCE
}

export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean
): Theme {
  if (preference === 'system') return systemDark ? 'dark' : 'light'
  return preference
}
