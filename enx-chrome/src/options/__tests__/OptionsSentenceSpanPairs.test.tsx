// The sentence span pairs switch (ADR-103 Decision 5) on the options page,
// driven through the real preference client down to the background messages.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import Options from '@/options/Options'
import { sendMessageToBackground } from '@/services/api'

jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'https://enx-api.wiloon.lab',
    frontendBaseUrl: 'https://enx.wiloon.lab',
    environment: 'homelab',
  },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))

const send = sendMessageToBackground as jest.Mock

type View = { value: boolean | null; effective: boolean; editable: boolean }
const off: View = { value: null, effective: false, editable: true }
const on: View = { value: true, effective: true, editable: true }

const prefs = (sentenceSpanPairs?: View) => ({
  aiWordFallback: off,
  aiWordFallbackNoticeAck: off,
  ...(sentenceSpanPairs ? { sentenceSpanPairs } : {}),
})

// The server answers every preference message with `data`; a PUT with `saved`.
const serverSays = (data: object, saved: object = data) =>
  send.mockImplementation(async (message: { type: string }) => ({
    success: true,
    data: message.type === 'updatePreferences' ? saved : data,
  }))

const spanSwitch = () =>
  screen.findByRole('checkbox', { name: /Highlight matching phrases/ })

const settled = () =>
  waitFor(() => expect(screen.queryAllByText('Loading...')).toHaveLength(0))

beforeEach(() => {
  jest.resetAllMocks()
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
})

it('is off by default and says that it uses more credits', async () => {
  serverSays(prefs(off))
  render(<Options />)

  const box = await spanSwitch()
  expect(box).not.toBeChecked()
  expect(box).toBeEnabled()
  expect(box).toHaveAccessibleName(/uses more credits/)
})

it('shows the server view, which is on', async () => {
  serverSays(prefs(on))
  render(<Options />)

  expect(await spanSwitch()).toBeChecked()
})

it('is not editable for a user who cannot use AI', async () => {
  serverSays(prefs({ value: null, effective: false, editable: false }))
  render(<Options />)

  const box = await spanSwitch()
  expect(box).toBeDisabled()
  expect(box).toHaveClass('disabled:cursor-not-allowed')
  expect(box.closest('label')).toHaveClass('cursor-not-allowed', 'opacity-60')
})

it('sends the PUT on a toggle and shows what the server answers', async () => {
  serverSays(prefs(off), prefs(on))
  render(<Options />)

  fireEvent.click(await spanSwitch())

  await waitFor(() =>
    expect(send).toHaveBeenCalledWith({
      type: 'updatePreferences',
      changes: { sentenceSpanPairs: true },
    })
  )
  await waitFor(async () => expect(await spanSwitch()).toBeChecked())
})

it('keeps the current value and explains when saving fails', async () => {
  send.mockImplementation(async (message: { type: string }) =>
    message.type === 'updatePreferences'
      ? { success: false, error: 'Could not save' }
      : { success: true, data: prefs(off) }
  )
  render(<Options />)

  fireEvent.click(await spanSwitch())

  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
  expect(await spanSwitch()).not.toBeChecked()
})

it('shows the cached value, read-only, when the server is unreachable', async () => {
  send.mockImplementation(async ({ type }) => type === 'learningAccess'
      ? { access: 'signed-in', subject: 'user-a' } : { success: false, error: 'HTTP 500' })
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) =>
      key === 'enx-server-preferences-cache' ? { [key]: { owner: 'user-a', data: prefs(on) } } : {}
  )
  render(<Options />)

  const box = await spanSwitch()
  expect(box).toBeChecked()
  expect(box).toBeDisabled()
})

describe('a response or cached copy without the key', () => {
  const aiSwitch = () => screen.findByTestId('ai-word-fallback-toggle')

  it('leaves the existing settings usable and offers no switch', async () => {
    serverSays(prefs())
    render(<Options />)

    expect(await aiSwitch()).toBeEnabled()
    await settled()
    expect(screen.queryByTestId('sentence-span-pairs-toggle')).toBeNull()

    fireEvent.click(await aiSwitch())
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'updatePreferences',
        changes: { aiWordFallback: true },
      })
    )
  })

  it('still shows the cached existing settings when the server is unreachable', async () => {
    send.mockImplementation(async ({ type }) => type === 'learningAccess'
      ? { access: 'signed-in', subject: 'user-a' } : { success: false, error: 'HTTP 500' })
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(
      async (key: string) =>
        key === 'enx-server-preferences-cache' ? { [key]: { owner: 'user-a', data: prefs() } } : {}
    )
    render(<Options />)

    expect(await aiSwitch()).toBeDisabled()
    await settled()
    expect(screen.queryByTestId('sentence-span-pairs-toggle')).toBeNull()
  })
})
