// The theme on the extension's own pages: popup, side panel and options put
// `.dark` and `color-scheme` on <html> (ADR-087 Decisions 6 and 8), so the
// canvas, scrollbars and native controls follow too.

import {
  getStoredThemePreference,
  onThemePreferenceChange,
} from '@/config/preferences'
import type { Theme } from '@/lib/theme'
import { watchThemePolicy } from '@/lib/watchThemePolicy'
import { themePolicyRequired } from '@/lib/themePolicy'
import { config } from '@/config/env'
import { watchTheme } from '@/lib/themeWatch'
import type { ThemeWatch, ThemeWatchDeps } from '@/lib/themeWatch'

/** The extension's real storage and `matchMedia`, for `watchTheme`. */
export const extensionThemeDeps = (): ThemeWatchDeps => ({
  watchPolicy: themePolicyRequired(config.environment) ? watchThemePolicy : undefined,
  read: async () => (await getStoredThemePreference()).preference,
  onPreferenceChange: onThemePreferenceChange,
  matchMedia:
    typeof window.matchMedia === 'function'
      ? query => window.matchMedia(query)
      : undefined,
})

export const applyPageTheme = (doc: Document, theme: Theme): void => {
  const root = doc.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.style.colorScheme = theme
}

/**
 * Keeps <html> on the resolved theme. `ready` settles once the stored
 * preference is applied: await it before the first render, so there is no
 * flash of the other theme.
 */
export const startPageTheme = (doc: Document = document): ThemeWatch =>
  watchTheme(extensionThemeDeps(), theme => applyPageTheme(doc, theme))
