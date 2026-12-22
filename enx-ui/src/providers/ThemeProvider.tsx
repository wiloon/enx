'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react'
import {
  DEFAULT_THEME_PREFERENCE,
  type ThemePreference,
  resolveTheme,
} from '@/lib/theme'
import {
  browserThemeStore,
  readThemeRecord,
  saveThemePreference,
} from '@/lib/themeStorage'

import { newerTheme, type StoredThemePreference } from '@/lib/themeRecord'
import { getExtensionTheme, setExtensionTheme } from '@/lib/enxExtension'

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
// storage is blocked, the in-memory choice lasts until reload.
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
  const active = useRef(false)
  const memory = useRef<StoredThemePreference | null>(null)
  // The stored preference; `system` on the server and during hydration.
  const preference = useSyncExternalStore(
    subscribeToPreference,
    () => (memory.current ?? readThemeRecord(browserThemeStore())).preference,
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

  const adopt = useCallback((record: StoredThemePreference) => {
    memory.current = record
    changed.forEach((notify) => notify())
    applyTheme(record.preference, systemMedia()?.matches ?? false)
  }, [])

  const reconcile = useCallback(
    async function reconcile(
      remote: StoredThemePreference | null,
      sentAt?: number | null
    ) {
      if (!active.current || !remote) return
      const store = browserThemeStore()
      const stored = readThemeRecord(store)
      const local = newerTheme(memory.current ?? stored, stored)
      const winner = newerTheme(local, remote)
      if (
        winner.updatedAt !== null &&
        (winner.updatedAt !== stored.updatedAt ||
          winner.preference !== stored.preference)
      ) {
        saveThemePreference(store, winner.preference, winner.updatedAt)
      }
      adopt(winner)
      if (
        winner.updatedAt !== null &&
        winner.updatedAt !== remote.updatedAt &&
        winner.updatedAt !== sentAt
      ) {
        await reconcile(await setExtensionTheme(winner), winner.updatedAt)
      }
    },
    [adopt]
  )

  useEffect(() => {
    active.current = true
    const refresh = () => void getExtensionTheme().then(reconcile)
    const visible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      active.current = false
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [reconcile])

  const setPreference = useCallback(
    (next: ThemePreference) => {
      const record = { preference: next, updatedAt: Date.now() }
      saveThemePreference(browserThemeStore(), next, record.updatedAt)
      adopt(record)
      void setExtensionTheme(record).then((remote) =>
        reconcile(remote, record.updatedAt)
      )
    },
    [adopt, reconcile]
  )

  const value = useMemo(
    () => ({ preference, setPreference }),
    [preference, setPreference]
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
