import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import Options from '@/options/Options'

// A non-production build: the one where the old API server switch was shown.
jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'https://enx-api.wiloon.lab',
    frontendBaseUrl: 'https://enx.wiloon.lab',
    environment: 'homelab',
  },
}))
jest.mock('@/lib/serverPreferences', () => ({
  fetchPreferences: jest.fn(async () => ({ ok: false })),
  updatePreferences: jest.fn(),
  readCachedPreferences: jest.fn(async () => null),
}))

it('shows the build environment and its API server', async () => {
  render(<Options />)

  expect(await screen.findByText('homelab')).toBeInTheDocument()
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
    ;(chrome.storage.local.get as jest.Mock).mockReset()
    ;(chrome.storage.local.set as jest.Mock).mockReset()
  })

  it('shows system when nothing is stored', async () => {
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    render(<Options />)
    expect(await screen.findByRole('radio', { name: 'System' })).toBeChecked()
  })

  it('writes the chosen preference with a timestamp', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1700000000000)
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
      'enx-theme-preference': { preference: 'light', updatedAt: 5 },
    })
    ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
    render(<Options />)
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))

    await waitFor(() =>
      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        'enx-theme-preference': {
          preference: 'dark',
          updatedAt: 1700000000000,
        },
      })
    )
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
  })
})

// The API server is fixed when the extension is built (#231).
it('offers no way to switch the API server', async () => {
  render(<Options />)
  await screen.findByText('homelab')

  expect(screen.queryByText(/API URL Configuration/i)).not.toBeInTheDocument()
  expect(screen.queryByLabelText(/API URL/i)).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Save|Reset to Default|Local|Lab/ })
  ).not.toBeInTheDocument()
})
