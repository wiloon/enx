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
export default function AppearanceSetting() {
  const [preference, setPreference] = useState<ThemePreference>('system')

  const revision = useRef(0)
  const requestId = useRef(0)
  const confirmedRequest = useRef(0)

  useEffect(() => {
    let alive = true
    const initialRevision = revision.current
    const initialRequest = confirmedRequest.current
    const off = onThemePreferenceChange(next => {
      revision.current++
      if (alive) setPreference(next)
    })
    void readThemePreference()
      .then(stored => {
        if (
          alive &&
          revision.current === initialRevision &&
          confirmedRequest.current === initialRequest
        ) {
          setPreference(stored.preference)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
      revision.current++
      off()
    }
  }, [])

  const choose = async (next: ThemePreference) => {
    const id = ++requestId.current
    const eventRevision = revision.current
    try {
      const stored = await setStoredThemePreference(next)
      if (eventRevision === revision.current && id > confirmedRequest.current) {
        confirmedRequest.current = id
        setPreference(stored.preference)
      }
    } catch {
      // The radio group keeps the last confirmed choice.
    }
  }

  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="flex gap-4">
        {THEME_PREFERENCES.map(option => (
          <label
            key={option}
            className="flex items-center gap-2 text-sm text-foreground cursor-pointer"
          >
            <input
              type="radio"
              name="theme-preference"
              value={option}
              checked={preference === option}
              onChange={() => choose(option)}
              className="h-4 w-4 accent-brand focus:ring-brand"
            />
            {LABELS[option]}
          </label>
        ))}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        System follows your operating system&apos;s light or dark setting.
      </p>
    </fieldset>
  )
}
