import {
  THEME_PREFERENCE_KEY,
  getStoredThemePreference,
  onThemePreferenceChange,
  setStoredThemePreference,
} from '@/config/preferences'

const storage = chrome.storage.local as unknown as {
  get: jest.Mock
  set: jest.Mock
}
const onChanged = chrome.storage.onChanged as unknown as {
  addListener: jest.Mock
  removeListener: jest.Mock
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('theme preference storage', () => {
  it('is system with no timestamp when absent', async () => {
    storage.get.mockResolvedValue({})
    await expect(getStoredThemePreference()).resolves.toEqual({
      preference: 'system',
      updatedAt: null,
    })
  })

  it('reads the stored preference and timestamp', async () => {
    storage.get.mockResolvedValue({
      [THEME_PREFERENCE_KEY]: { preference: 'dark', updatedAt: 1234 },
    })
    await expect(getStoredThemePreference()).resolves.toEqual({
      preference: 'dark',
      updatedAt: 1234,
    })
  })

  it('reads a corrupt value as system', async () => {
    storage.get.mockResolvedValue({
      [THEME_PREFERENCE_KEY]: { preference: 'blue', updatedAt: 'x' },
    })
    await expect(getStoredThemePreference()).resolves.toEqual({
      preference: 'system',
      updatedAt: null,
    })
  })

  it('reads system when storage throws', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    storage.get.mockRejectedValue(new Error('no storage'))
    await expect(getStoredThemePreference()).resolves.toEqual({
      preference: 'system',
      updatedAt: null,
    })
  })

  it('writes the preference with its timestamp', async () => {
    storage.set.mockResolvedValue(undefined)
    await setStoredThemePreference('light', 99)
    expect(storage.set).toHaveBeenCalledWith({
      [THEME_PREFERENCE_KEY]: { preference: 'light', updatedAt: 99 },
    })
  })

  it('notifies a change, and system when the key is removed', () => {
    const handler = jest.fn()
    const off = onThemePreferenceChange(handler)
    const listener = onChanged.addListener.mock.calls[0][0]
    listener(
      {
        [THEME_PREFERENCE_KEY]: {
          newValue: { preference: 'dark', updatedAt: 1 },
        },
      },
      'local'
    )
    listener({ [THEME_PREFERENCE_KEY]: {} }, 'local')
    listener({ other: { newValue: 1 } }, 'local')
    listener({ [THEME_PREFERENCE_KEY]: { newValue: {} } }, 'sync')
    expect(handler.mock.calls).toEqual([['dark'], ['system']])
    off()
    expect(onChanged.removeListener).toHaveBeenCalledWith(listener)
  })
})
