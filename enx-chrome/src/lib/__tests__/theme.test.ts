import { parseThemePreference, resolveTheme } from '../theme'

describe('resolveTheme', () => {
  it.each([
    ['light', true, 'light'],
    ['light', false, 'light'],
    ['dark', true, 'dark'],
    ['dark', false, 'dark'],
    ['system', true, 'dark'],
    ['system', false, 'light'],
  ] as const)(
    '%s with system dark=%s is %s',
    (preference, systemDark, want) => {
      expect(resolveTheme(preference, systemDark)).toBe(want)
    }
  )

  it.each([undefined, null, '', 'Dark', 'auto', 42, {}])(
    'resolves an unknown stored value (%p) as system',
    raw => {
      const preference = parseThemePreference(raw)
      expect(preference).toBe('system')
      expect(resolveTheme(preference, true)).toBe('dark')
      expect(resolveTheme(preference, false)).toBe('light')
    }
  )
})
