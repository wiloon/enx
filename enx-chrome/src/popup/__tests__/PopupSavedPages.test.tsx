/**
 * Popup saved pages keyed by the selected auth adapter's subject (ADR-032 /
 * ADR-036). Seeds storage with literal pre-change keys, not through
 * storageKeyFor, so a wrong subject forwarded to useSavedPage fails the test.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'

const PAGE_URL = 'https://example.com/article'

// Bound in the selectPopupAuth mock factory (hoisted before imports).
import { harness, makeUser } from '@/test/fakePopupAuthHarness'

jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: 'http://localhost:3000',
    auth: {
      provider: 'clerk',
      publishableKey: 'pk_test_x',
      syncHost: 'https://clerk.localhost.test',
    },
    uiOrigins: ['http://localhost:3000'],
    rssxOrigins: [],
    environment: 'test',
    buildCommit: 'abc',
    builtAt: '2026-01-01T00:00:00.000Z',
  },
}))

jest.mock('@/components/CatglishLogo', () => {
  function MockCatglishLogo() {
    return <div data-testid="catglish-logo" />
  }
  return MockCatglishLogo
})
jest.mock('@/components/ArticleChoiceControl', () => () => null)
jest.mock('@/components/LearningModeCard', () => () => null)
jest.mock('@/components/DebugPanel', () => () => null)
jest.mock('@/components/PageReportPrompt', () => () => null)
jest.mock('@/hooks/useActiveTabSidePanel', () => ({
  useActiveTabSidePanel: () => ({ open: false, toggle: jest.fn() }),
}))
jest.mock('@/hooks/useAutoEnableSite', () => ({
  useAutoEnableSite: () => ({ site: null }),
}))
jest.mock('@/hooks/useWordHighlightEnabled', () => ({
  useWordHighlightEnabled: () => ({
    enabled: false,
    setEnabled: jest.fn(),
  }),
}))
jest.mock('@/lib/enableLearningMode', () => ({
  disableLearningModeOnTab: jest.fn(),
  enableLearningModeOnTab: jest.fn(),
  getLearningModeStatusOnTab: jest.fn(async () => 'off'),
}))
jest.mock('@/lib/learningModeCommand', () => ({
  learningModeShortcut: () => undefined,
  openShortcutSettings: jest.fn(),
}))
jest.mock('@/lib/learningModeStatus', () => ({
  isLearningModeOn: () => false,
}))

jest.mock('@/lib/auth/selectPopupAuth', () => {
  const mod =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factory
    require('@/test/fakePopupAuthHarness') as typeof import('@/test/fakePopupAuthHarness')
  const selectPopupAuth = jest.fn(() => ({ Provider: mod.FakeAuthProvider }))
  mod.harness.selectPopupAuth = selectPopupAuth
  return { selectPopupAuth }
})

import Popup from '../Popup'

let stored: Record<string, unknown>
const summary = {
  stats: { wordsReadThisWeek: 500, vocabTotal: 42, vocabMastered: 7 },
  billing: null,
}
const send = jest.mocked(chrome.runtime.sendMessage)

beforeEach(() => {
  harness.user = makeUser('user-a')
  send
    .mockReset()
    .mockImplementation(message =>
      Promise.resolve(
        message.type === 'refreshPopupPolicy' ? Date.now() + 60000 : summary
      )
    )
  stored = {
    // Literal pre-change keys — not storageKeyFor(...).
    'savedPages:user-a': {
      [PAGE_URL]: { id: 'page-a', url: PAGE_URL },
    },
    'savedPages:user-b': {},
  }
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) => (key in stored ? { [key]: stored[key] } : {})
  )
  ;(chrome.storage.local.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => {
      Object.assign(stored, items)
    }
  )
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
    { id: 1, url: PAGE_URL, title: 'An article' },
  ])
  ;(chrome.commands.getAll as jest.Mock).mockResolvedValue([])
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
    version: '0.0.0',
  })
})

describe('Popup saved pages through the selected auth adapter', () => {
  it('hides statistics until an enabled popup policy arrives', async () => {
    send.mockResolvedValue(0)
    render(<Popup />)
    await screen.findByTestId('save-link-card')
    expect(screen.queryByTestId('popup-stats-card')).not.toBeInTheDocument()
    expect(
      send.mock.calls.some(([message]) => message.type === 'GET_POPUP_SUMMARY')
    ).toBe(false)
  })

  it('revokes and expires an open statistics card without accepting stale replies', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(100000)
    const replies: ((value: number) => void)[] = []
    send.mockImplementation(message =>
      message.type === 'refreshPopupPolicy'
        ? new Promise(resolve => replies.push(resolve))
        : Promise.resolve(summary)
    )
    const calls = jest.mocked(chrome.storage.onChanged.addListener)
    calls.mockClear()
    const view = render(<Popup />)
    const policy = async (expiry: number) => {
      await act(async () => {
        for (const [listener] of calls.mock.calls) {
          listener(
            { 'enx-popup-policy-expires-at': { newValue: expiry } },
            'local'
          )
        }
      })
    }
    const card = () => screen.queryByTestId('popup-stats-card')
    try {
      await act(async () => {})
      expect(card()).not.toBeInTheDocument()
      await act(async () => replies.shift()!(0))
      expect(card()).not.toBeInTheDocument()
      await policy(160000)
      expect(
        await screen.findByRole('link', { name: '42 words saved' })
      ).toBeInTheDocument()
      await act(async () => window.dispatchEvent(new Event('focus')))
      await policy(0)
      await act(async () => replies.shift()!(160000))
      expect(card()).not.toBeInTheDocument()
      await policy(160000)
      expect(card()).toBeInTheDocument()
      await act(async () => jest.advanceTimersByTimeAsync(60000))
      expect(card()).not.toBeInTheDocument()
      expect(replies).toHaveLength(1)
      await act(async () => replies.shift()!(160000))
      expect(card()).not.toBeInTheDocument()
      expect(
        send.mock.calls.filter(
          ([message]) => message.type === 'GET_POPUP_SUMMARY'
        )
      ).toHaveLength(2)
    } finally {
      view.unmount()
      jest.useRealTimers()
    }
  })

  it('selects the popup adapter from the stamped clerk provider', () => {
    // Called once when Popup.tsx loads (production entry), not on each render.
    expect(harness.selectPopupAuth).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'clerk' })
    )
  })

  it('shows user-a saved state, then user-b after the adapter subject switches', async () => {
    render(<Popup />)

    await waitFor(() => {
      expect(screen.getByTestId('save-link-card')).toBeInTheDocument()
    })
    expect(
      within(screen.getByTestId('save-link-card')).getByText('Link saved')
    ).toBeInTheDocument()

    expect(
      await screen.findByRole('link', { name: '42 words saved' })
    ).toBeInTheDocument()
    await act(async () => {
      harness.user = { ...harness.user, fullName: 'Updated name' }
      harness.listeners.forEach(l => l())
    })
    expect(screen.getByText('Updated name')).toBeInTheDocument()
    expect(screen.getByText('Link saved')).toBeInTheDocument()
    expect(
      send.mock.calls.filter(
        ([message]) => message.type === 'GET_POPUP_SUMMARY'
      )
    ).toHaveLength(1)
    const readStorage = jest.mocked(chrome.storage.local.get)
    readStorage.mockClear()
    let finishRead!: (value: object) => void
    readStorage.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishRead = resolve
        })
    )
    send.mockImplementation(message =>
      message.type === 'refreshPopupPolicy'
        ? Promise.resolve(Date.now() + 60000)
        : new Promise(() => {})
    )
    await act(async () => {
      harness.user = makeUser('user-b')
      harness.listeners.forEach(l => l())
    })

    expect(screen.queryByText('Link saved')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: '42 words saved' })
    ).not.toBeInTheDocument()
    expect(screen.getByText('Name user-b')).toBeInTheDocument()
    await act(async () => finishRead({}))

    await waitFor(() => {
      expect(readStorage).toHaveBeenCalledWith('savedPages:user-b')
      expect(
        within(screen.getByTestId('save-link-card')).getByTestId(
          'save-link-save'
        )
      ).toBeInTheDocument()
    })
  })

  it('ignores a save response that arrives after switching accounts', async () => {
    stored['savedPages:user-a'] = {}
    let finishSave!: (value: object) => void
    send.mockImplementation(message =>
      message.type === 'savePage'
        ? new Promise(resolve => {
            finishSave = resolve
          })
        : Promise.resolve(summary)
    )
    render(<Popup />)
    const button = await screen.findByTestId('save-link-save')
    await act(async () => button.click())
    await act(async () => {
      harness.user = makeUser('user-b')
      harness.listeners.forEach(listener => listener())
    })
    await screen.findByTestId('save-link-save')
    await act(async () =>
      finishSave({
        success: true,
        data: {
          success: true,
          created: true,
          page: { id: 'late', url: PAGE_URL },
        },
      })
    )
    expect(stored['savedPages:user-a']).toEqual({})
    expect(stored['savedPages:user-b']).toEqual({})
    expect(screen.getByTestId('save-link-save')).toBeInTheDocument()
  })
})
