// The side panel's 中 / EN switch for the tab's current explanation language
// (ADR-147): the content script owns the value, the panel only shows it.

// jscpd:ignore-start (each test file mocks the config it needs; a jest.mock factory cannot be shared)
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/config/env', () => ({
  config: { frontendBaseUrl: 'http://localhost:3000' },
}))
jest.mock('@/services/api', () => ({ sendMessageToBackground: jest.fn() }))
// jscpd:ignore-end (the shared test header ends here)

import { sendMessageToBackground } from '@/services/api'
import { emptyPanelHistory, panelHistoryKey } from '@/lib/panelHistoryStore'
import { PREFERENCES_CACHE_KEY } from '@/lib/serverPreferences'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import SidePanel from '../SidePanel'

const TAB = 7

type RuntimeListener = (message: unknown, sender: unknown) => void
type TabListener = (...args: unknown[]) => void

const send = sendMessageToBackground as jest.Mock
const tabsSend = () => chrome.tabs.sendMessage as jest.Mock

let installed: ReturnType<typeof installPanelHistoryChrome>
let preference: 'zh-Hans' | 'en'
let tabValue: Record<number, string | undefined>
let runtimeListeners: RuntimeListener[]
let activatedListeners: TabListener[]
let updatedListeners: TabListener[]

const preferencesData = (effective: string) => ({
  aiWordFallback: { value: null, effective: true, editable: true },
  aiWordFallbackNoticeAck: { value: null, effective: false, editable: true },
  explanationLanguage: { value: null, effective, editable: true },
})
const cached = (data: ReturnType<typeof preferencesData>) => ({ owner: 'user-a', data })
const preferences = (effective: string) => ({
  success: true,
  data: preferencesData(effective),
})

const collect = (target: unknown[]) => (listener: never) => {
  target.push(listener)
}

beforeEach(() => {
  jest.clearAllMocks()
  window.history.replaceState({}, '', `/sidepanel.html?tabId=${TAB}`)
  installed = installPanelHistoryChrome({ tabId: TAB })
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  preference = 'zh-Hans'
  tabValue = {}
  runtimeListeners = []
  activatedListeners = []
  updatedListeners = []
  send.mockImplementation(async (message: { type: string }) =>
    message.type === 'learningAccess' ? { access: 'signed-in', subject: 'user-a' } :
    message.type === 'getPreferences'
      ? preferences(preference)
      : { success: true }
  )
  tabsSend().mockImplementation(
    async (tabId: number, message: { action: string }) =>
      message.action === 'getCurrentExplanationLanguage'
        ? tabValue[tabId] === undefined
          ? {}
          : { explanationLanguage: tabValue[tabId] }
        : { success: true }
  )
  ;(chrome.runtime.onMessage.addListener as jest.Mock).mockImplementation(
    collect(runtimeListeners)
  )
  ;(chrome.runtime.onMessage.removeListener as jest.Mock).mockImplementation(
    (listener: RuntimeListener) => {
      runtimeListeners = runtimeListeners.filter(l => l !== listener)
    }
  )
  ;(chrome.tabs as unknown as Record<string, unknown>).onActivated = {
    addListener: jest.fn(collect(activatedListeners)),
    removeListener: jest.fn(),
  }
  ;(chrome.tabs.onUpdated.addListener as jest.Mock).mockImplementation(
    collect(updatedListeners)
  )
})

const group = () => screen.findByRole('group', { name: 'Explanation language' })
const pressed = async (name: string) =>
  (await screen.findByRole('button', { name })).getAttribute('aria-pressed')
const hear = (message: unknown, tabId: number) =>
  act(async () => {
    runtimeListeners.forEach(l => l(message, { tab: { id: tabId } }))
  })
const changed = (explanationLanguage: string) => ({
  type: 'currentExplanationLanguageChanged',
  explanationLanguage,
})
const note = () => screen.queryByTestId('sidepanel-language-note')
const sentToTab = (action: string) =>
  tabsSend().mock.calls.filter(([, message]) => message.action === action)

// Holds the panel's first read of the tab open, clicks English meanwhile, and
// returns the handles that settle that read.
const clickEnglishBeforeTheFirstAnswer = async () => {
  const read = {
    answer: (_value: unknown) => {},
    fail: (_error: Error) => {},
  }
  tabsSend().mockImplementation(
    (_tabId: number, message: { action: string }) =>
      message.action === 'getCurrentExplanationLanguage'
        ? new Promise((resolve, reject) => {
            read.answer = resolve
            read.fail = reject
          })
        : Promise.resolve({ success: true })
  )
  render(<SidePanel />)
  await group()
  await waitFor(() =>
    expect(sentToTab('getCurrentExplanationLanguage')).toHaveLength(1)
  )
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'English' }))
  })
  return read
}

describe('the current explanation language switch', () => {
  it.each([
    { enabled: true, recovers: false },
    { enabled: false, recovers: false },
    { enabled: true, recovers: true },
    { enabled: false, recovers: true },
  ])('waits for confirmed preferences and captures the language ($enabled, recovery: $recovers)', async ({ enabled, recovers }) => {
    if (recovers) tabValue[TAB] = 'en'
    installed.seedSession({ [panelHistoryKey(TAB)]: { ...emptyPanelHistory(), entries: [{
      kind: 'sentence', id: 'saved', sentence: 'Cats are great.', clickedWord: '',
      status: 'loaded', chinese: 'Great pets.', chineseLanguage: 'en', errorMessage: '', words: [],
    }] } })
    let confirm!: (value: unknown) => void
    send.mockImplementation(({ type }) => type === 'learningAccess'
      ? Promise.resolve({ access: 'signed-in', subject: 'user-a' }) : type === 'getPreferences'
      ? new Promise(resolve => { confirm = resolve })
      : Promise.resolve({ success: true }))
    render(<SidePanel />)
    const surface = await screen.findByText('Cats are great.')
    const click = () => {
      const selection = window.getSelection()!
      const range = document.createRange()
      range.setStart(surface.firstChild!, 0)
      range.setEnd(surface.firstChild!, 4)
      selection.removeAllRanges()
      selection.addRange(range)
      fireEvent.mouseUp(surface)
    }
    await act(async () => click())
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'getOneWord' }))
    expect(installed.sessionBag[panelHistoryKey(TAB)]).toMatchObject({ entries: [{ words: [] }] })
    const data = (effective: string) => ({ ...preferencesData(effective),
      explanationLanguageSwitch: { effective: enabled, value: enabled, editable: true },
    })
    if (recovers) {
      await act(async () => confirm({ success: false }))
      await act(async () => click())
      expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'getOneWord' }))
      await act(async () => installed.fireStorageChange({ [PREFERENCES_CACHE_KEY]: { newValue: cached(data('zh-Hans')) } }, 'local'))
    } else {
      await act(async () => confirm({ success: true, data: data('zh-Hans') }))
    }
    if (enabled) {
      await waitFor(async () => expect(await pressed(recovers ? 'English' : 'Simplified Chinese')).toBe('true'))
      click()
      await hear(changed('en'), TAB)
    } else {
      await hear({ ...changed('zh-Hans'), switchEnabled: false }, TAB)
      await act(async () => installed.fireStorageChange({ [PREFERENCES_CACHE_KEY]: { newValue: cached(data('en')) } }, 'local'))
      await hear(changed('zh-Hans'), 99)
      click()
    }
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'getOneWord', word: 'cats', explanationLanguage: enabled && !recovers ? 'zh-Hans' : 'en',
    })))
  })

  it('hides the whole language row after refreshing preferences in its own tab', async () => {
    tabValue[TAB] = 'en'
    tabsSend().mockResolvedValue({
      ok: true,
      data: {
        ...preferencesData('zh-Hans'),
        explanationLanguageSwitch: { value: false, effective: false, editable: true },
      },
    })
    await act(async () => { render(<SidePanel />) })

    expect(tabsSend()).toHaveBeenCalledWith(TAB, {
      action: 'refreshExplanationLanguagePreferences',
    })
    expect(screen.queryByRole('group', { name: 'Explanation language' })).toBeNull()
    expect(note()).toBeNull()
  })

  it('shows the tab value, and follows a change the popover made', async () => {
    tabValue[TAB] = 'en'
    render(<SidePanel />)
    await waitFor(async () => expect(await pressed('English')).toBe('true'))

    await hear(changed('zh-Hans'), TAB)
    expect(await pressed('Simplified Chinese')).toBe('true')
  })

  it('ignores a change announced by another tab', async () => {
    render(<SidePanel />)
    await group()
    await hear(changed('en'), 99)
    expect(await pressed('Simplified Chinese')).toBe('true')
    expect(await pressed('English')).toBe('false')
  })

  it('sets the tab language on click and writes no preference', async () => {
    render(<SidePanel />)
    await waitFor(async () =>
      expect(await pressed('Simplified Chinese')).toBe('true')
    )
    fireEvent.click(screen.getByRole('button', { name: 'English' }))

    await waitFor(() =>
      expect(tabsSend()).toHaveBeenCalledWith(TAB, {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'en',
      })
    )
    expect(await pressed('English')).toBe('true')
    expect(send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'updatePreferences' })
    )
    // Preference publication belongs to the worker.
    expect(
      (chrome.storage.local.set as jest.Mock).mock.calls.flatMap(([items]) =>
        Object.keys(items)
      )
    ).toEqual([])
  })

  it('shows the note exactly when the tab value differs from the preference', async () => {
    tabValue[TAB] = 'en'
    render(<SidePanel />)
    await waitFor(() => expect(note()).not.toBeNull())
    expect(note()).toHaveTextContent('This page only · Set as default')

    await hear(changed('zh-Hans'), TAB)
    expect(note()).toBeNull()
  })

  it('saves the selected language explicitly and reports success', async () => {
    tabValue[TAB] = 'en'
    send.mockImplementation(async ({ type, changes }) =>
      preferences(type === 'updatePreferences' ? changes.explanationLanguage : preference)
    )
    render(<SidePanel />)
    const save = await screen.findByRole('button', { name: 'Set as default' })
    send.mockClear()
    fireEvent.click(save)
    await screen.findByText('Default language updated')
    expect(send.mock.calls).toEqual([[{ type: 'updatePreferences', changes: { explanationLanguage: 'en' } }]])
    expect(note()).toBeNull()
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
  })

  it('retains the choice on failure and allows retry', async () => {
    tabValue[TAB] = 'en'
    send.mockImplementation(async ({ type }) =>
      type === 'updatePreferences' ? { success: false } : preferences(preference)
    )
    render(<SidePanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }))
    await screen.findByText("Couldn't save the explanation language.")
    expect(await pressed('English')).toBe('true')
    send.mockResolvedValue(preferences('en'))
    fireEvent.click(screen.getByRole('button', { name: 'Set as default' }))
    await screen.findByText('Default language updated')
    expect(note()).toBeNull()
  })

  it('keeps a newer choice while a save is pending', async () => {
    tabValue[TAB] = 'en'
    let finish!: (result: unknown) => void
    send.mockImplementation(async ({ type }) => type === 'learningAccess'
      ? { access: 'signed-in', subject: 'user-a' } : type === 'updatePreferences'
      ? new Promise(resolve => { finish = resolve }) : preferences(preference))
    render(<SidePanel />)
    const save = await screen.findByRole('button', { name: 'Set as default' })
    fireEvent.click(save)
    expect(save).toBeDisabled()
    await hear(changed('zh-Hans'), TAB)
    await act(async () => finish(preferences('en')))
    expect(await pressed('Simplified Chinese')).toBe('true')
    expect(note()).toHaveTextContent('This page only · Set as default')
  })

  it('does not replace another tab choice when the original panel save finishes', async () => {
    tabValue[TAB] = 'en'
    tabValue[99] = 'zh-Hans'
    let finish!: (result: unknown) => void
    send.mockImplementation(async ({ type }) => type === 'learningAccess'
      ? { access: 'signed-in', subject: 'user-a' } : type === 'updatePreferences'
      ? new Promise(resolve => { finish = resolve }) : preferences(preference))
    const first = render(<SidePanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }))
    await waitFor(() => expect(finish).toBeDefined())
    first.unmount()
    window.history.replaceState({}, '', '/sidepanel.html?tabId=99')
    render(<SidePanel />)
    await waitFor(async () => expect(await pressed('Simplified Chinese')).toBe('true'))
    await act(async () => {
      preference = 'en'
      finish(preferences(preference))
      installed.fireStorageChange({ [PREFERENCES_CACHE_KEY]: { newValue: cached(preferencesData(preference)) } }, 'local')
    })
    expect(await pressed('Simplified Chinese')).toBe('true')
    expect(note()).toHaveTextContent('This page only · Set as default')
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
  })

  it.each(['loading', 'unavailable', 'signed-out', 'unknown saved', 'unknown current', 'non-editable'])(
    'does not offer a save when %s', async scenario => {
      tabValue[TAB] = scenario === 'unknown current' ? 'fr' : 'en'
      ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
        [PREFERENCES_CACHE_KEY]: cached(preferencesData(preference)),
      })
      send.mockImplementation(async () => {
        if (scenario === 'loading') return new Promise(() => {})
        if (scenario === 'unavailable') return { success: false }
        if (scenario === 'signed-out') return { sessionExpired: true }
        const data = preferencesData(scenario === 'unknown saved' ? 'fr' : preference)
        data.explanationLanguage.editable = scenario !== 'non-editable'
        return { success: true, data }
      })
      await act(async () => { render(<SidePanel />) })
      expect(screen.queryByRole('button', { name: 'Set as default' })).toBeNull()
    }
  )

  it('hides the note when the tab has no value of its own', async () => {
    render(<SidePanel />)
    await group()
    expect(note()).toBeNull()
  })

  it('re-evaluates the note when the preference changes', async () => {
    tabValue[TAB] = 'en'
    const panelChrome = installed
    const tabAnswer = tabsSend().getMockImplementation()!
    tabsSend().mockImplementation((tabId, message) =>
      message.action === 'refreshExplanationLanguagePreferences'
        ? Promise.resolve({ ok: true, data: preferencesData(preference) })
        : tabAnswer(tabId, message)
    )
    render(<SidePanel />)
    await waitFor(() => expect(note()).not.toBeNull())
    expect(send).not.toHaveBeenCalledWith({ type: 'getPreferences' })

    // A confirmed worker publication reaches the panel using its tab reader.
    await act(async () => {
      panelChrome.fireStorageChange(
        {
          [PREFERENCES_CACHE_KEY]: { newValue: cached(preferencesData('en')) },
        },
        'local'
      )
    })
    await waitFor(() => expect(note()).toBeNull())
    await hear(changed('zh-Hans'), TAB)
    send.mockResolvedValue(preferences('zh-Hans'))
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }))
    await screen.findByText('Default language updated')
    expect(note()).toBeNull()
  })

  it('asks again when its tab is activated or finishes loading', async () => {
    render(<SidePanel />)
    await group()
    tabValue[TAB] = 'en'

    await act(async () => {
      activatedListeners.forEach(l => l({ tabId: 99 }))
    })
    expect(await pressed('English')).toBe('false')

    await act(async () => {
      activatedListeners.forEach(l => l({ tabId: TAB }))
    })
    await waitFor(async () => expect(await pressed('English')).toBe('true'))

    tabValue[TAB] = undefined
    await act(async () => {
      updatedListeners.forEach(l => l(TAB, { status: 'complete' }))
    })
    await waitFor(async () =>
      expect(await pressed('Simplified Chinese')).toBe('true')
    )
  })

  it('sends a click made before the tab first answered, once it answers', async () => {
    const read = await clickEnglishBeforeTheFirstAnswer()
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)

    await act(async () => {
      read.answer({})
    })
    await waitFor(() =>
      expect(tabsSend()).toHaveBeenCalledWith(TAB, {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'en',
      })
    )
    expect(await pressed('English')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Simplified Chinese' }))
    await waitFor(() =>
      expect(tabsSend()).toHaveBeenCalledWith(TAB, {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'zh-Hans',
      })
    )
  })

  it('drops a click made before the tab answered when the tab has no receiver', async () => {
    const read = await clickEnglishBeforeTheFirstAnswer()
    await act(async () => {
      read.fail(new Error('Receiving end does not exist.'))
    })
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
    expect(await pressed('English')).toBe('true')
  })

  it('keeps the switch and language from a newer broadcast after a delayed disabled reply', async () => {
    const read = await clickEnglishBeforeTheFirstAnswer()
    await hear({ ...changed('zh-Hans'), switchEnabled: true }, TAB)

    await act(async () => {
      read.answer({ explanationLanguage: 'en', switchEnabled: false })
    })

    expect(await pressed('Simplified Chinese')).toBe('true')
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
  })

  it('drops a pending click when the current tab reply disables switching', async () => {
    const read = await clickEnglishBeforeTheFirstAnswer()
    await act(async () => {
      read.answer({ explanationLanguage: 'zh-Hans', switchEnabled: false })
    })

    expect(screen.queryByRole('group', { name: 'Explanation language' })).toBeNull()
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
  })

  it('shows the preference and sends nothing when the tab has no receiver', async () => {
    tabsSend().mockRejectedValue(new Error('Receiving end does not exist.'))
    render(<SidePanel />)
    await waitFor(async () =>
      expect(await pressed('Simplified Chinese')).toBe('true')
    )
    tabsSend().mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'English' }))
    expect(await pressed('English')).toBe('true')
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)
  })
})
