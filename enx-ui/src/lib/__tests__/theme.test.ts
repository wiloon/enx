import { parseThemePreference, resolveTheme } from '../theme'
import {
  THEME_PREFERENCE_KEY,
  THEME_SAVED_AT_KEY,
  readThemePreference,
  saveThemePreference,
} from '../themeStorage'
import { PRE_PAINT_THEME_SCRIPT } from '../themeScript'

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
    (raw) => {
      const preference = parseThemePreference(raw)
      expect(preference).toBe('system')
      expect(resolveTheme(preference, true)).toBe('dark')
      expect(resolveTheme(preference, false)).toBe('light')
    }
  )
})

describe('theme storage', () => {
  const throwing = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('blocked')
    },
  }

  it('saves the preference with its timestamp and reads it back', () => {
    const data = new Map<string, string>()
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    }
    saveThemePreference(store, 'dark', 1234)
    expect(data.get(THEME_SAVED_AT_KEY)).toBe('1234')
    expect(readThemePreference(store)).toBe('dark')
  })

  it('reads a corrupt stored value as system', () => {
    const store = { getItem: () => '{"x":1', setItem: () => {} }
    expect(readThemePreference(store)).toBe('system')
  })

  it('reads system when storage throws, and a save does not throw', () => {
    expect(readThemePreference(throwing)).toBe('system')
    expect(() => saveThemePreference(throwing, 'dark', 1)).not.toThrow()
  })

  it('reads system without a store', () => {
    expect(readThemePreference(null)).toBe('system')
  })
})

describe('pre-paint script', () => {
  function run(stored: string | null | 'throws', systemDark: boolean) {
    document.documentElement.className = ''
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => {
      if (stored === 'throws') throw new Error('blocked')
      return key === THEME_PREFERENCE_KEY ? stored : null
    })
    window.matchMedia = jest.fn().mockReturnValue({ matches: systemDark })
    new Function(PRE_PAINT_THEME_SCRIPT)()
    return document.documentElement.classList.contains('dark')
  }

  afterEach(() => jest.restoreAllMocks())

  it.each([
    ['dark', false, true],
    ['light', true, false],
    ['system', true, true],
    ['system', false, false],
    [null, true, true],
    ['garbage', true, true],
    ['garbage', false, false],
    ['throws', true, true],
    ['throws', false, false],
  ] as const)('stored %s, system dark %s: .dark is %s', (stored, sys, want) => {
    expect(run(stored, sys)).toBe(want)
  })

  it('agrees with resolveTheme', () => {
    for (const stored of ['light', 'dark', 'system', 'x', null]) {
      for (const sys of [true, false]) {
        expect(run(stored, sys)).toBe(
          resolveTheme(parseThemePreference(stored), sys) === 'dark'
        )
      }
    }
  })
})
