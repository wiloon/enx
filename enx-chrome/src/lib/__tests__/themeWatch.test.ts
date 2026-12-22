import { watchTheme } from '../themeWatch'
import type { ThemePreference } from '../theme'

const setup = (
  stored: ThemePreference,
  systemDark: boolean,
  locked = false
) => {
  let policyChange: ((expiresAt: number) => void) | undefined
  let changeHandler: ((p: ThemePreference) => void) | null = null
  const unsubscribe = jest.fn()
  let mediaListener: (() => void) | null = null
  const media = {
    matches: systemDark,
    addEventListener: jest.fn((_: string, l: () => void) => {
      mediaListener = l
    }),
    removeEventListener: jest.fn(),
  }
  const deps = {
    read: jest.fn().mockResolvedValue(stored),
    onPreferenceChange: jest.fn((h: (p: ThemePreference) => void) => {
      changeHandler = h
      return unsubscribe
    }),
    matchMedia: jest.fn(() => media),
    watchPolicy: locked
      ? (apply: (expiresAt: number) => void) => {
          policyChange = apply
          return unsubscribe
        }
      : undefined,
  }
  const applied: string[] = []
  const watch = watchTheme(deps, theme => applied.push(theme))
  return {
    watch,
    applied,
    media,
    unsubscribe,
    setSystemDark: (dark: boolean) => {
      media.matches = dark
      mediaListener?.()
    },
    change: (p: ThemePreference) => changeHandler?.(p),
    policy: (expiresAt: number) => policyChange?.(expiresAt),
  }
}

describe('watchTheme', () => {
  it('resolves the stored preference once read', async () => {
    const t = setup('dark', false)
    await expect(t.watch.ready).resolves.toBe('dark')
    expect(t.watch.current()).toBe('dark')
    expect(t.applied.at(-1)).toBe('dark')
  })

  it('follows the system live while the preference is system', async () => {
    const t = setup('system', false)
    await t.watch.ready
    expect(t.watch.current()).toBe('light')
    t.setSystemDark(true)
    expect(t.watch.current()).toBe('dark')
    expect(t.applied.at(-1)).toBe('dark')
  })

  it('ignores the system once the preference is explicit', async () => {
    const t = setup('light', false)
    await t.watch.ready
    t.setSystemDark(true)
    expect(t.watch.current()).toBe('light')
  })

  it('applies a storage change', async () => {
    const t = setup('light', false)
    await t.watch.ready
    t.change('dark')
    expect(t.watch.current()).toBe('dark')
    expect(t.applied.at(-1)).toBe('dark')
  })

  it('keeps a change that arrives before the first read finishes', async () => {
    const t = setup('light', false)
    t.change('dark')
    await t.watch.ready
    expect(t.watch.current()).toBe('dark')
  })

  it('ignores live preference and OS changes while locked and restores the latest preference', async () => {
    const t = setup('system', false, true)
    await t.watch.ready
    t.setSystemDark(true)
    t.change('dark')
    expect(t.watch.current()).toBe('light')
    t.policy(Date.now() + 60000)
    expect(t.watch.current()).toBe('dark')
    t.change('system')
    t.setSystemDark(false)
    expect(t.watch.current()).toBe('light')
    t.policy(0)
    t.setSystemDark(true)
    expect(t.applied.at(-1)).toBe('light')
    t.watch.stop()
  })

  it('removes its listeners on stop and stops applying', async () => {
    const t = setup('system', false)
    await t.watch.ready
    t.watch.stop()
    expect(t.unsubscribe).toHaveBeenCalled()
    expect(t.media.removeEventListener).toHaveBeenCalled()
    const count = t.applied.length
    t.change('dark')
    expect(t.applied).toHaveLength(count)
  })
})
