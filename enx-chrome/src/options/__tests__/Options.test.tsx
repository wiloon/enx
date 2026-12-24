import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import Options from '@/options/Options'
import { deferred } from '@/test/deferred'
import { THEME_PREFERENCE_KEY as key } from '@/config/preferences'

// The dedicated HomeLab test build retains selectable appearance.
jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'https://enx-api.wiloon.lab',
    frontendBaseUrl: 'https://enx.wiloon.lab',
    environment: 'homelab-test',
  },
}))
jest.mock('@/lib/serverPreferences', () => ({
  watchCachedPreferences: () => () => {},
  fetchPreferences: jest.fn(async () => ({ ok: false })),
  refreshPreferences: jest.fn(async () => ({ ok: false })),
  updatePreferences: jest.fn(),
  readCachedPreferences: jest.fn(async () => null),
}))

it('shows the build environment and its API server', async () => {
  render(<Options />)

  expect(await screen.findByText('homelab-test')).toBeInTheDocument()
  expect(screen.getByText('https://enx-api.wiloon.lab')).toBeInTheDocument()
})

describe('sharing article choices (ADR-073)', () => {
  function storedSharing(initial?: boolean) {
    const data: Record<string, unknown> =
      initial === undefined ? {} : { 'enx-article-choice-sharing': initial }
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(
      async (key: string) => (key in data ? { [key]: data[key] } : {})
    )
    ;(chrome.storage.local.set as jest.Mock).mockImplementation(
      async (items: Record<string, unknown>) => {
        Object.assign(data, items)
      }
    )
    return data
  }

  afterEach(() => {
    ;(chrome.storage.local.get as jest.Mock).mockReset()
    ;(chrome.storage.local.set as jest.Mock).mockReset()
  })

  it('is off until answered and turning it on writes the setting the popup asks about', async () => {
    const stored = storedSharing()
    render(<Options />)
    const toggle = await screen.findByRole('checkbox', {
      name: /Share my article choices/,
    })
    expect(toggle).not.toBeChecked()

    fireEvent.click(toggle)

    await waitFor(() =>
      expect(stored).toEqual({ 'enx-article-choice-sharing': true })
    )
    expect(toggle).toBeChecked()
  })

  it('shows an earlier yes, turns it off, and says what turning it off keeps', async () => {
    const stored = storedSharing(true)
    render(<Options />)
    const toggle = await screen.findByRole('checkbox', {
      name: /Share my article choices/,
    })
    await waitFor(() => expect(toggle).toBeChecked())
    expect(
      screen.getByText(/stops future sends.*remain until you delete your account/)
    ).toBeInTheDocument()

    fireEvent.click(toggle)

    await waitFor(() =>
      expect(stored).toEqual({ 'enx-article-choice-sharing': false })
    )
    expect(toggle).not.toBeChecked()
  })
})

describe('hover sentence translate (ADR-068)', () => {
  function storedPrefs(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(
      async (key: string) => (key in data ? { [key]: data[key] } : {})
    )
    ;(chrome.storage.local.set as jest.Mock).mockImplementation(
      async (items: Record<string, unknown>) => {
        Object.assign(data, items)
      }
    )
    return data
  }

  afterEach(() => {
    ;(chrome.storage.local.get as jest.Mock).mockReset()
    ;(chrome.storage.local.set as jest.Mock).mockReset()
  })

  it('defaults translate off with shade disabled, and enables shade when translate is turned on', async () => {
    storedPrefs()
    render(<Options />)
    const translate = await screen.findByTestId('hover-sentence-translate-toggle')
    const shade = screen.getByTestId('hover-sentence-shade-toggle')
    expect(translate).not.toBeChecked()
    expect(shade).toBeChecked()
    expect(shade).toBeDisabled()

    fireEvent.click(translate)
    await waitFor(() => expect(translate).toBeChecked())
    expect(shade).not.toBeDisabled()
  })

  it('persists the translate switch', async () => {
    const stored = storedPrefs()
    render(<Options />)
    const translate = await screen.findByTestId('hover-sentence-translate-toggle')
    fireEvent.click(translate)
    await waitFor(() =>
      expect(stored['enx-hover-sentence-translate-enabled']).toBe(true)
    )
  })

  it('persists the shade switch through Options', async () => {
    const stored = storedPrefs({ 'enx-hover-sentence-translate-enabled': true })
    render(<Options />)
    const shade = await screen.findByTestId('hover-sentence-shade-toggle')
    fireEvent.click(shade)
    await waitFor(() =>
      expect(stored['enx-hover-sentence-shade-enabled']).toBe(false)
    )
  })
})

describe('appearance (ADR-087)', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    ;(chrome.runtime.sendMessage as jest.Mock).mockReset()
    ;(chrome.storage.local.get as jest.Mock).mockReset()
    ;(chrome.storage.local.set as jest.Mock).mockReset()
  })

  it('shows system when nothing is stored', async () => {
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    render(<Options />)
    expect(await screen.findByRole('radio', { name: 'System' })).toBeChecked()
  })

  const light = { preference: 'light', updatedAt: 5 }
  const dark = { preference: 'dark', updatedAt: 1700000000000 }
  const get = jest.mocked(chrome.storage.local.get) as jest.Mock
  const send = jest.mocked(chrome.runtime.sendMessage) as jest.Mock
  const radio = (name: string) => screen.getByRole('radio', { name })

  function expectOnlyRequestedWrites(count: number) {
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(count)
  }

  function setup(initial = light, pendingRead?: Promise<unknown>) {
    jest.spyOn(Date, 'now').mockReturnValue(dark.updatedAt)
    const stored = { [key]: initial }
    get.mockImplementation(async requested =>
      requested === key && pendingRead ? pendingRead : { ...stored }
    )
    const replies: ((reply: unknown) => void)[] = []
    send.mockImplementation((_request, reply) => {
      replies.push(reply)
    })
    render(<Options />)
    return { stored, replies }
  }

  it('writes the chosen preference with a timestamp', async () => {
    const { stored, replies } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    fireEvent.click(radio('Dark'))
    expect(send).toHaveBeenCalledWith(
      { type: 'setThemePreference', record: dark },
      expect.any(Function)
    )
    stored[key] = dark
    await act(async () => replies[0]({ success: true, record: dark }))
    expect(radio('Dark')).toBeChecked()
    expect(stored[key]).toEqual(dark)
    expectOnlyRequestedWrites(1)
  })

  it('shows the authoritative preference when a choice is declined', async () => {
    const { stored, replies } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    const system = { preference: 'system', updatedAt: dark.updatedAt + 1 }
    stored[key] = system
    fireEvent.click(radio('Dark'))
    await act(async () => replies[0]({ success: true, record: system }))
    expect(radio('System')).toBeChecked()
    expect(stored[key]).toEqual(system)
    expectOnlyRequestedWrites(1)
  })

  it.each([
    { success: true, record: light },
    { success: false },
    undefined,
    { success: true, record: { preference: 'dark', updatedAt: null } },
  ])('retains the confirmed choice after reply %j', async reply => {
    const { stored, replies } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    fireEvent.click(radio('Dark'))
    await act(async () => replies[0](reply))
    expect(radio('Light')).toBeChecked()
    expect(stored[key]).toEqual(light)
    expectOnlyRequestedWrites(1)
  })

  it('retains the confirmed choice when messaging rejects', async () => {
    const { stored } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    send.mockImplementationOnce(() => {
      throw new Error('disconnected')
    })
    await act(async () => fireEvent.click(radio('Dark')))
    expect(radio('Light')).toBeChecked()
    expect(stored[key]).toEqual(light)
    expectOnlyRequestedWrites(1)
  })

  it('ignores a delayed initial read after a confirmed write', async () => {
    const initial = deferred<unknown>()
    const { stored, replies } = setup(light, initial.promise)
    fireEvent.click(radio('Dark'))
    stored[key] = dark
    await act(async () => replies[0]({ success: true, record: dark }))
    await act(async () => initial.resolve({ [key]: light }))
    expect(radio('Dark')).toBeChecked()
    expect(stored[key]).toEqual(dark)
    expectOnlyRequestedWrites(1)
  })

  it('can return to the confirmed choice while a write is pending', async () => {
    const { stored, replies } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    fireEvent.click(radio('Dark'))
    jest.mocked(Date.now).mockReturnValue(dark.updatedAt + 1)
    fireEvent.click(radio('Light'))
    const restored = { preference: 'light', updatedAt: dark.updatedAt + 1 }
    expect(send).toHaveBeenLastCalledWith(
      { type: 'setThemePreference', record: restored },
      expect.any(Function)
    )
    stored[key] = restored
    await act(async () => replies[1]({ success: true, record: restored }))
    await act(async () => replies[0]({ success: true, record: dark }))
    expect(radio('Light')).toBeChecked()
    expect(stored[key]).toEqual(restored)
    expectOnlyRequestedWrites(2)
  })

  it('ignores an older response after a newer confirmed write', async () => {
    const { stored, replies } = setup()
    await waitFor(() => expect(radio('Light')).toBeChecked())
    fireEvent.click(radio('Dark'))
    fireEvent.click(radio('System'))
    const system = { preference: 'system', updatedAt: dark.updatedAt + 1 }
    stored[key] = system
    await act(async () => replies[1]({ success: true, record: system }))
    await act(async () => replies[0]({ success: true, record: dark }))
    expect(radio('System')).toBeChecked()
    expect(stored[key]).toEqual(system)
    expectOnlyRequestedWrites(2)
  })

  it.each(['initial read', 'write response'])(
    'ignores a delayed %s after a storage event',
    async source => {
      const initial = deferred<unknown>()
      const add = jest.mocked(chrome.storage.onChanged.addListener)
      const start = add.mock.calls.length
      const { stored, replies } = setup(
        light,
        source === 'initial read' ? initial.promise : undefined
      )
      if (source === 'write response') {
        await waitFor(() => expect(radio('Light')).toBeChecked())
        fireEvent.click(radio('Dark'))
      }
      const system = { preference: 'system', updatedAt: dark.updatedAt + 1 }
      stored[key] = system
      await act(async () => {
        for (const [listener] of add.mock.calls.slice(start)) {
          listener({ [key]: { newValue: system } }, 'local')
        }
      })
      await act(async () => {
        if (source === 'initial read') initial.resolve({ [key]: light })
        else replies[0]({ success: true, record: dark })
      })
      expect(radio('System')).toBeChecked()
      expect(stored[key]).toEqual(system)
      expectOnlyRequestedWrites(source === 'initial read' ? 0 : 1)
    }
  )
})

// The API server is fixed when the extension is built (#231).
it('offers no way to switch the API server', async () => {
  render(<Options />)
  await screen.findByText('homelab-test')

  expect(screen.queryByText(/API URL Configuration/i)).not.toBeInTheDocument()
  expect(screen.queryByLabelText(/API URL/i)).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Save|Reset to Default|Local|Lab/ })
  ).not.toBeInTheDocument()
})

it.each(['production', 'homelab'].flatMap(target =>
  [undefined, 'dark', 'system'].map(preference => ({ target, preference }))
))(
  'starts $target pages light and disables Appearance with stored $preference',
  async ({ target, preference }) => {
    jest.clearAllMocks()
    const { config } = jest.requireMock('@/config/env')
    config.environment = target
    const originalMedia = window.matchMedia
    const media = {
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }
    window.matchMedia = jest.fn().mockReturnValue(media)
    const stored = preference ? { [key]: { preference, updatedAt: 42 } } : {}
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue(stored)
    const { startPageTheme } = await import('@/lib/pageTheme')
    document.documentElement.classList.add('dark')
    const page = startPageTheme()
    try {
      expect(document.documentElement).not.toHaveClass('dark')
      render(<Options />)
      await act(async () => {
        await page.ready
      })
      expect(screen.getByText('Appearance')).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
      for (const radio of screen.getAllByRole('radio', { name: /^(Light|Dark|System)$/ })) {
        expect(radio).toBeDisabled()
        fireEvent.click(radio)
      }
      expect(screen.getByText('Theme switching is unavailable in this release.')).toBeInTheDocument()
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'setThemePreference' }), expect.anything()
      )
      for (const matches of [false, true]) {
        media.matches = matches
        for (const [, listener] of media.addEventListener.mock.calls) listener()
        expect(document.documentElement.style.colorScheme).toBe('light')
      }
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
    } finally {
      page.stop()
      config.environment = 'homelab-test'
      window.matchMedia = originalMedia
    }
  }
)

it.each(['production', 'homelab'])('retags %s mounted surfaces and disables Appearance on lock and lease expiry', async target => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  jest.setSystemTime(100000)
  const { config } = jest.requireMock('@/config/env')
  config.environment = target
  const stored = { [key]: { preference: 'dark', updatedAt: 42 } }
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue(stored)
  const send = chrome.runtime.sendMessage as jest.Mock
  const replies: ((reply: unknown) => void)[] = []
  send.mockImplementation((request, reply) => {
    if (request.type === 'refreshThemePolicy') replies.push(reply)
  })
  const { startPageTheme, extensionThemeDeps } = await import('@/lib/pageTheme')
  const { watchTheme } = await import('@/lib/themeWatch')
  const { createThemedMountPoints } =
    await import('@/content/themedMountPoints')
  const { useResolvedTheme } = await import('@/hooks/useResolvedTheme')
  const page = startPageTheme()
  const points = createThemedMountPoints(() => overlay.current())
  const overlay = watchTheme(extensionThemeDeps(), points.retag)
  const element = document.createElement('div')
  points.track(element)
  const panel = renderHook(useResolvedTheme)
  const options = render(<Options />)
  const policy = async (expiry: number) => {
    await act(async () => {
      for (const [listener] of (
        chrome.storage.onChanged.addListener as jest.Mock
      ).mock.calls) {
        listener(
          { 'enx-theme-policy-expires-at': { newValue: expiry } },
          'local'
        )
      }
    })
  }
  const expectTheme = (dark: boolean) => {
    expect(document.documentElement.classList.contains('dark')).toBe(dark)
    expect(element.classList.contains('dark')).toBe(dark)
    expect(panel.result.current).toBe(dark ? 'dark' : 'light')
    expect(screen.getByRole('radio', { name: dark ? 'Dark' : 'Light' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveProperty('disabled', !dark)
  }
  try {
    await act(async () => {
      await Promise.all([page.ready, overlay.ready])
    })
    expectTheme(false)
    await act(async () => replies.splice(0).forEach(reply => reply(0)))
    await policy(160000)
    expectTheme(true)
    const replyLater = send.getMockImplementation()!
    send.mockImplementation(() => { throw new Error('worker unavailable') })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expectTheme(true)
    send.mockImplementation(replyLater)
    await act(async () => window.dispatchEvent(new Event('focus')))
    await policy(0)
    await act(async () => {
      replies.forEach(reply => reply(160000))
    })
    expectTheme(false)
    await policy(160000)
    expectTheme(true)
    const latePanel = renderHook(useResolvedTheme)
    expect(latePanel.result.current).toBe('dark')
    await act(async () => {
      jest.advanceTimersByTime(60000)
    })
    expectTheme(false)
    expect(latePanel.result.current).toBe('light')
    latePanel.unmount()
    const newMount = document.createElement('div')
    points.track(newMount)
    expect(newMount).not.toHaveClass('dark')
    expect(stored[key]).toEqual({ preference: 'dark', updatedAt: 42 })
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    expect(
      send.mock.calls.every(
        ([request]) => request.type === 'refreshThemePolicy'
      )
    ).toBe(true)
  } finally {
    options.unmount()
    panel.unmount()
    page.stop()
    overlay.stop()
    config.environment = 'homelab-test'
    send.mockReset()
    jest.useRealTimers()
  }
})
