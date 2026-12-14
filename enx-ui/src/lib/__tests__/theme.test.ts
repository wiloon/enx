import { parseThemePreference, resolveTheme } from '../theme'
import {
  THEME_PREFERENCE_KEY,
  THEME_SAVED_AT_KEY,
  readThemePreference,
  saveThemePreference,
} from '../themeStorage'
import { PRE_PAINT_THEME_SCRIPT } from '../themeScript'

describe('resolveTheme', () => {
  it('an explicit preference ignores the OS', () => {
    for (const systemDark of [true, false]) {
      expect(resolveTheme('light', systemDark)).toBe('light')
      expect(resolveTheme('dark', systemDark)).toBe('dark')
    }
  })

  it('system follows the OS', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  it('an unknown stored value falls back to system', () => {
    for (const raw of [undefined, null, '', 'Dark', 'auto', 42, {}]) {
      expect(parseThemePreference(raw)).toBe('system')
    }
  })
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
