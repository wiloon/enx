import { useEffect, useState } from 'react'
import {
  getStoredThemePreference,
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

  useEffect(() => {
    let alive = true
    void getStoredThemePreference().then(stored => {
      if (alive) setPreference(stored.preference)
    })
    const off = onThemePreferenceChange(next => {
      if (alive) setPreference(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const choose = (next: ThemePreference) => {
    setPreference(next)
    void setStoredThemePreference(next, Date.now())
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
