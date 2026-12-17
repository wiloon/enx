'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react'
import {
  DEFAULT_THEME_PREFERENCE,
  type ThemePreference,
  resolveTheme,
} from '@/lib/theme'
import {
  browserThemeStore,
  readThemePreference,
  saveThemePreference,
} from '@/lib/themeStorage'

const DARK_QUERY = '(prefers-color-scheme: dark)'

type ThemeContextValue = {
  preference: ThemePreference
  setPreference: (preference: ThemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: DEFAULT_THEME_PREFERENCE,
  setPreference: () => {},
})

export function useThemePreference(): ThemeContextValue {
  return useContext(ThemeContext)
}

// The preference lives in localStorage; a save in this tab notifies here. If
// storage is blocked a save is dropped, the page still follows the choice
// until it reloads, and the switch keeps showing the stored value.
const changed = new Set<() => void>()

function subscribeToPreference(onChange: () => void) {
  changed.add(onChange)
  return () => void changed.delete(onChange)
}

function systemMedia(): MediaQueryList | null {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia(DARK_QUERY)
    : null
}

function applyTheme(preference: ThemePreference, systemDark: boolean) {
  document.documentElement.classList.toggle(
    'dark',
    resolveTheme(preference, systemDark) === 'dark'
  )
}

// Applies `.dark` to <html> (the inline pre-paint script already did before
// first paint) and keeps it right: only when the preference changes or, on
// `system`, when the OS theme changes. It never rewrites the class on render,
// so a page that sets `.dark` by hand keeps it.
export default function ThemeProvider({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // The stored preference; `system` on the server and during hydration.
  const preference = useSyncExternalStore(
    subscribeToPreference,
    () => readThemePreference(browserThemeStore()),
    () => DEFAULT_THEME_PREFERENCE
  )

  useEffect(() => {
    if (preference !== 'system') return
    const media = systemMedia()
    if (!media) return
    const follow = () => applyTheme('system', media.matches)
    media.addEventListener('change', follow)
    return () => media.removeEventListener('change', follow)
  }, [preference])

  const setPreference = useCallback((next: ThemePreference) => {
    saveThemePreference(browserThemeStore(), next, Date.now())
    changed.forEach((notify) => notify())
    applyTheme(next, systemMedia()?.matches ?? false)
  }, [])

  const value = useMemo(
    () => ({ preference, setPreference }),
    [preference, setPreference]
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
