// Keeps the resolved theme current (ADR-087 Decisions 2 and 5): the stored
// preference, read once, then every storage change and every system
// colour-scheme change while the preference is `system`. Storage and
// matchMedia come in through `deps`, so the rule runs on fakes.

import { resolveTheme } from '@/lib/theme'
import type { Theme, ThemePreference } from '@/lib/theme'

interface MediaQueryLike {
  matches: boolean
  addEventListener: (type: 'change', listener: () => void) => void
  removeEventListener: (type: 'change', listener: () => void) => void
}

export interface ThemeWatchDeps {
  read: () => Promise<ThemePreference>
  onPreferenceChange: (handler: (p: ThemePreference) => void) => () => void
  watchPolicy?: (apply: (expiresAt: number) => void) => () => void
  /** Bound `window.matchMedia`, absent where the browser has none. */
  matchMedia?: (query: string) => MediaQueryLike
}

export interface ThemeWatch {
  /** The resolved theme now; the system's until the first read finishes. */
  current: () => Theme
  /** Settles with the theme once the stored preference has been read. */
  ready: Promise<Theme>
  /** Removes every listener; nothing is applied afterwards. */
  stop: () => void
}

export function watchTheme(
  deps: ThemeWatchDeps,
  apply: (theme: Theme) => void
): ThemeWatch {
  const mql = deps.matchMedia?.('(prefers-color-scheme: dark)')
  let preference: ThemePreference = 'system'
  let expiry = deps.watchPolicy ? 0 : Infinity
  const effectiveTheme = (): Theme =>
    expiry > Date.now()
      ? resolveTheme(preference, mql?.matches ?? false)
      : 'light'
  let theme: Theme = effectiveTheme()
  if (deps.watchPolicy) apply(theme)
  let stopped = false
  let heardChange = false

  const update = () => {
    if (stopped) return
    const next = effectiveTheme()
    if (next === theme) return
    theme = next
    apply(theme)
  }

  const onSystemChange = () => update()
  mql?.addEventListener('change', onSystemChange)
  const unsubscribe = deps.onPreferenceChange(next => {
    heardChange = true
    preference = next
    update()
  })

  const stopPolicy = deps.watchPolicy?.(next => {
    expiry = next
    update()
  })

  const ready = deps.read().then(
    stored => {
      // A change heard while reading is newer than the read.
      if (!heardChange) preference = stored
      if (!stopped) {
        theme = effectiveTheme()
        apply(theme)
      }
      return theme
    },
    () => theme
  )

  return {
    current: effectiveTheme,
    ready,
    stop: () => {
      stopped = true
      unsubscribe()
      stopPolicy?.()
      mql?.removeEventListener('change', onSystemChange)
    },
  }
}
