import { useEffect, useRef, useState } from 'react'
import {
  readThemePreference,
  onThemePreferenceChange,
  setStoredThemePreference,
} from '@/config/preferences'
import { THEME_PREFERENCES } from '@/lib/theme'
import type { ThemePreference } from '@/lib/theme'

const LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
}

// ADR-087 Decision 3: the three-way theme control. Choosing writes the
// preference and its timestamp; every surface follows through storage.
export default function AppearanceSetting({ selectable }: { selectable: boolean }) {
  const [preference, setPreference] = useState<ThemePreference>('system')

  const selection = useRef({
    confirmed: 'system' as ThemePreference,
    eventRevision: 0,
    nextRequest: 0,
    confirmedRequest: 0,
    pendingRequest: null as number | null,
  })

  useEffect(() => {
    let alive = true
    const current = selection.current
    const initialRevision = current.eventRevision
    const initialRequest = current.confirmedRequest
    const off = onThemePreferenceChange(next => {
      current.eventRevision++
      current.confirmed = next
      current.pendingRequest = null
      if (alive) setPreference(next)
    })
    void readThemePreference()
      .then(stored => {
        if (
          alive &&
          current.eventRevision === initialRevision &&
          current.confirmedRequest === initialRequest
        ) {
          current.confirmed = stored.preference
          if (current.pendingRequest === null) setPreference(stored.preference)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
      current.eventRevision++
      off()
    }
  }, [])

  const choose = async (next: ThemePreference) => {
    if (!selectable) return
    const current = selection.current
    const id = ++current.nextRequest
    const eventRevision = current.eventRevision
    current.pendingRequest = id
    setPreference(next)
    try {
      const stored = await setStoredThemePreference(next)
      if (
        eventRevision === current.eventRevision &&
        id > current.confirmedRequest
      ) {
        current.confirmedRequest = id
        current.confirmed = stored.preference
      }
    } catch {
      // Restore the last confirmed choice when this edit settles.
    }
    if (eventRevision !== current.eventRevision) return
    if (current.pendingRequest === id) current.pendingRequest = null
    if (current.pendingRequest === null) setPreference(current.confirmed)
  }

  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="flex gap-4">
        {THEME_PREFERENCES.map(option => (
          <label
            key={option}
            className={`flex items-center gap-2 text-sm text-foreground ${selectable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
          >
            <input
              type="radio"
              name="theme-preference"
              value={option}
              checked={(selectable ? preference : 'light') === option}
              disabled={!selectable}
              onChange={() => choose(option)}
              className="h-4 w-4 accent-brand focus:ring-brand"
            />
            {LABELS[option]}
          </label>
        ))}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {selectable
          ? "System follows your operating system's light or dark setting."
          : 'Theme switching is unavailable in this release.'}
      </p>
    </fieldset>
  )
}
