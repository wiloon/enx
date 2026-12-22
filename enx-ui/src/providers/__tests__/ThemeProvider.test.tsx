import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ThemeProvider from '../ThemeProvider'
import ThemeSwitch from '@/components/site/ThemeSwitch'
import { setRuntimeEnv } from '@/test/runtimeEnv'

const send = jest.fn()
const save = (preference: string, updatedAt: number) => {
  localStorage.setItem('enx-theme-preference', preference)
  localStorage.setItem('enx-theme-saved-at', String(updatedAt))
}
const reply = (preference: string, updatedAt: number | null) => ({
  ok: true,
  record: { preference, updatedAt },
})

function mount() {
  render(
    <ThemeProvider>
      <ThemeSwitch
        name="appearance"
        labels={{
          group: 'Appearance',
          light: 'Light',
          dark: 'Dark',
          system: 'System',
        }}
      />
    </ThemeProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('dark')
  setRuntimeEnv({ ENX_EXTENSION_ID: 'test-ext-id' })
  send.mockReset()
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { runtime: { sendMessage: send } },
  })
})

it('adopts the newer extension choice with its original timestamp', async () => {
  save('light', 10)
  send.mockImplementation((_id, _message, cb) => cb(reply('dark', 20)))
  mount()
  await waitFor(() =>
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
  )
  expect(document.documentElement).toHaveClass('dark')
  expect(localStorage.getItem('enx-theme-saved-at')).toBe('20')
  expect(send).toHaveBeenCalledWith(
    'test-ext-id',
    { type: 'enx:get-theme' },
    expect.any(Function)
  )
  expect(send).toHaveBeenCalledTimes(1)
})

it.each([
  ['get', 'switch'],
  ['set', 'switch'],
  ['get', 'tab'],
  ['set', 'tab'],
])(
  'keeps the newer choice after a deferred %s reply and %s update',
  async (kind, source) => {
    let respond: (response: unknown) => void = () => {}
    send.mockImplementation((_id, message, cb) => {
      if (
        message.type === 'enx:' + kind + '-theme' &&
        !send.mock.calls
          .slice(0, -1)
          .some((call) => call[1].type === message.type)
      ) {
        respond = cb
      } else
        cb({ ok: true, record: message.record ?? reply('system', null).record })
    })
    mount()
    if (kind === 'set')
      fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    if (source === 'tab') save('dark', Date.now() + 100)
    else {
      const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 100)
      fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
      now.mockRestore()
    }
    const timestamp = localStorage.getItem('enx-theme-saved-at')
    await act(async () => respond(reply('light', 1)))
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement).toHaveClass('dark')
    expect(localStorage.getItem('enx-theme-saved-at')).toBe(timestamp)
    expect(send).toHaveBeenCalledWith(
      'test-ext-id',
      {
        type: 'enx:set-theme',
        record: { preference: 'dark', updatedAt: Number(timestamp) },
      },
      expect.any(Function)
    )
  }
)

it.each([
  ['dark', 10, 'system', null],
  ['system', 10, 'system', null],
  ['light', 10, 'dark', 10],
] as const)(
  'preserves local %s at %s against remote %s at %s',
  async (local, localTime, remote, remoteTime) => {
    save(local, localTime)
    send.mockImplementation((_id, message, cb) =>
      cb(
        message.record
          ? { ok: true, record: message.record }
          : reply(remote, remoteTime)
      )
    )
    await act(async () => mount())
    expect(localStorage.getItem('enx-theme-preference')).toBe(local)
    expect(localStorage.getItem('enx-theme-saved-at')).toBe(String(localTime))
    expect(send).toHaveBeenCalledTimes(remoteTime === null ? 2 : 1)
    if (remoteTime === null)
      expect(send).toHaveBeenLastCalledWith(
        'test-ext-id',
        {
          type: 'enx:set-theme',
          record: { preference: local, updatedAt: localTime },
        },
        expect.any(Function)
      )
  }
)

it.each([
  { ok: false, reason: 'unknown-type' },
  { ok: true, record: { preference: 'dark', updatedAt: null } },
  { ok: true, record: { preference: 'dark', updatedAt: -1 } },
  { ok: true, record: { preference: 'dark', updatedAt: Infinity } },
  { ok: true, record: { preference: 'dark', updatedAt: '20' } },
  { ok: false, record: { preference: 'dark', updatedAt: 20 } },
  undefined,
])(
  'keeps the local choice after invalid reply %p and retries on focus',
  async (invalid) => {
    save('light', 10)
    send.mockImplementation((_id, _message, cb) => cb(invalid))
    await act(async () => mount())
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    expect(localStorage.getItem('enx-theme-saved-at')).toBe('10')
    send.mockImplementation((_id, _message, cb) => cb(reply('dark', 20)))
    await act(async () => fireEvent.focus(window))
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(localStorage.getItem('enx-theme-saved-at')).toBe('20')
  }
)

it('follows OS changes only when reconciliation selects system', async () => {
  const media = new EventTarget() as MediaQueryList
  Object.defineProperty(media, 'matches', { configurable: true, value: false })
  window.matchMedia = jest.fn(() => media)
  const os = (dark: boolean) => {
    Object.defineProperty(media, 'matches', { configurable: true, value: dark })
    act(() => media.dispatchEvent(new Event('change')))
  }
  send.mockImplementation((_id, _message, cb) => cb(reply('system', 10)))
  await act(async () => mount())
  expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()
  expect(localStorage.getItem('enx-theme-saved-at')).toBe('10')
  os(true)
  expect(document.documentElement).toHaveClass('dark')
  send.mockImplementation((_id, _message, cb) => cb(reply('light', 20)))
  await act(async () => fireEvent.focus(window))
  expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
  os(false)
  os(true)
  expect(document.documentElement).not.toHaveClass('dark')
  send.mockImplementation((_id, _message, cb) => cb(reply('system', 30)))
  await act(async () => fireEvent.focus(window))
  expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()
  expect(document.documentElement).toHaveClass('dark')
  os(false)
  expect(document.documentElement).not.toHaveClass('dark')
})

it.each(['absent', 'unconfigured', 'throws', 'timeout', 'lastError'])(
  'keeps local switching usable with a %s bridge and retries when visible',
  async (failure) => {
    jest.useFakeTimers()
    try {
      const runtime = { sendMessage: send, lastError: undefined as unknown }
      Object.defineProperty(globalThis, 'chrome', {
        configurable: true,
        value: failure === 'absent' ? undefined : { runtime },
      })
      if (failure === 'unconfigured') setRuntimeEnv({ ENX_EXTENSION_ID: '' })
      if (failure === 'throws')
        send.mockImplementation(() => {
          throw new Error('disconnected')
        })
      if (failure === 'lastError') {
        runtime.lastError = 'disconnected'
        send.mockImplementation((_id, _message, cb) => cb(reply('light', 20)))
      }
      mount()
      fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
      await act(async () => jest.advanceTimersByTime(2000))
      expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
      expect(document.documentElement).toHaveClass('dark')
      const updatedAt = Number(localStorage.getItem('enx-theme-saved-at'))
      Object.defineProperty(globalThis, 'chrome', {
        configurable: true,
        value: { runtime: { sendMessage: send } },
      })
      setRuntimeEnv({ ENX_EXTENSION_ID: 'test-ext-id' })
      send.mockImplementation((_id, _message, cb) =>
        cb(reply('light', updatedAt + 1))
      )
      await act(async () => fireEvent(document, new Event('visibilitychange')))
      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
      expect(document.documentElement).not.toHaveClass('dark')
    } finally {
      jest.useRealTimers()
    }
  }
)

it('adopts the authoritative newer record returned by set', async () => {
  send.mockImplementation((_id, message, cb) =>
    cb(
      message.record
        ? reply('system', message.record.updatedAt + 1)
        : reply('system', null)
    )
  )
  await act(async () => mount())
  await act(async () =>
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
  )
  expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()
  expect(localStorage.getItem('enx-theme-saved-at')).toBe(
    String(send.mock.calls[1][1].record.updatedAt + 1)
  )
})

it('keeps the current shared storage choice when its timestamp equals the cached choice', async () => {
  save('light', 10)
  send.mockImplementation((_id, _message, cb) => cb(reply('light', 10)))
  await act(async () => mount())
  save('dark', 10)
  await act(async () => fireEvent.focus(window))
  expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
  expect(localStorage.getItem('enx-theme-preference')).toBe('dark')
  expect(send).toHaveBeenCalledTimes(2)
})

it('retains a newer in-memory user choice when storage writes fail', async () => {
  save('light', 10)
  send.mockImplementation((_id, message, cb) =>
    cb({ ok: true, record: message.record ?? reply('light', 20).record })
  )
  const blocked = jest
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('storage blocked')
    })
  try {
    mount()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    await act(async () => fireEvent.focus(window))
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement).toHaveClass('dark')
    expect(localStorage.getItem('enx-theme-saved-at')).toBe('10')
    expect(send).toHaveBeenLastCalledWith(
      'test-ext-id',
      {
        type: 'enx:set-theme',
        record: { preference: 'dark', updatedAt: expect.any(Number) },
      },
      expect.any(Function)
    )
  } finally {
    blocked.mockRestore()
  }
})
