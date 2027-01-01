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
import { latestPageWordKey, pendingSentenceKey } from '@/lib/sidePanel'
import { emptyPanelHistory, panelHistoryKey } from '@/lib/panelHistoryStore'
import { PREFERENCES_CACHE_KEY } from '@/lib/serverPreferences'
import { installPanelHistoryChrome } from '@/test/installPanelHistoryChrome'
import { deferred } from '@/test/deferred'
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
const hear = (message: unknown, tabId: number, source: { frameId?: number; documentId?: string } = {}) =>
  act(async () => {
    runtimeListeners.forEach(l => l(message, { tab: { id: tabId }, ...source }))
  })
const changed = (explanationLanguage: string) => ({
  type: 'currentExplanationLanguageChanged',
  explanationLanguage,
})
const note = () => screen.queryByTestId('sidepanel-language-note')
const sentToTab = (action: string) =>
  tabsSend().mock.calls.filter(([, message]) => message.action === action)

// One open preference save, so a test can publish the cache or change the
// page choice before the reply.
const holdPreferenceSave = () => {
  let finish: ((result: unknown) => void) | undefined
  send.mockImplementation(async ({ type }: { type: string }) =>
    type === 'learningAccess'
      ? { access: 'signed-in', subject: 'user-a' }
      : type === 'updatePreferences'
        ? new Promise(resolve => {
            finish = resolve
          })
        : preferences(preference)
  )
  return {
    started: () => finish !== undefined,
    settle: (result: unknown) => {
      if (!finish) throw new Error('preference save was not started')
      finish(result)
    },
  }
}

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
    }, { frameId: 0 })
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
      }, { frameId: 0 })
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

  it('announces success in the same live region when the preference cache arrives before the save replies', async () => {
    tabValue[TAB] = 'en'
    const save = holdPreferenceSave()
    render(<SidePanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }))
    await waitFor(() => expect(save.started()).toBe(true))
    const region = screen.getByRole('status')
    expect(region).toHaveTextContent('')

    preference = 'en'
    await act(async () => {
      installed.fireStorageChange(
        { [PREFERENCES_CACHE_KEY]: { newValue: cached(preferencesData('en')) } },
        'local'
      )
    })
    await waitFor(() => expect(note()).toBeNull())
    expect(region.isConnected).toBe(true)
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('')
    expect(region.parentElement?.querySelector('[aria-hidden="true"]')).toHaveTextContent(
      'This page only · Set as default'
    )

    await act(async () => save.settle(preferences('en')))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('Default language updated')
    expect(region).not.toHaveClass('sr-only')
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
    const pending = holdPreferenceSave()
    render(<SidePanel />)
    const save = await screen.findByRole('button', { name: 'Set as default' })
    fireEvent.click(save)
    expect(save).toBeDisabled()
    await hear(changed('zh-Hans'), TAB)
    await act(async () => pending.settle(preferences('en')))
    expect(await pressed('Simplified Chinese')).toBe('true')
    expect(note()).toHaveTextContent('This page only · Set as default')
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Default language updated')
    expect(status).not.toHaveClass('sr-only')
    expect(note()).not.toContainElement(status)
  })

  it('does not replace another tab choice when the original panel save finishes', async () => {
    tabValue[TAB] = 'en'
    tabValue[99] = 'zh-Hans'
    const pending = holdPreferenceSave()
    const first = render(<SidePanel />)
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }))
    await waitFor(() => expect(pending.started()).toBe(true))
    first.unmount()
    window.history.replaceState({}, '', '/sidepanel.html?tabId=99')
    render(<SidePanel />)
    await waitFor(async () => expect(await pressed('Simplified Chinese')).toBe('true'))
    await act(async () => {
      preference = 'en'
      pending.settle(preferences(preference))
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
      }, { frameId: 0 })
    )
    expect(await pressed('English')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Simplified Chinese' }))
    await waitFor(() =>
      expect(tabsSend()).toHaveBeenCalledWith(TAB, {
        action: 'setCurrentExplanationLanguage',
        explanationLanguage: 'zh-Hans',
      }, { frameId: 0 })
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

describe('explanation language recovery', () => {
  const LOAD_ALERT =
    "Couldn't load the explanation language. Click a word to try again."
  const SENTENCE = 'Cats chase mice quickly.'

  const clickSentenceWord = (sentenceText: string, word: string) => {
    const surface = screen.getByText(sentenceText)
    const node = surface.firstChild as Text
    const start = sentenceText.indexOf(word)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + word.length)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    fireEvent.mouseUp(surface)
  }

  const seedSentence = (overrides: Record<string, unknown> = {}) => {
    installed.seedSession({
      [panelHistoryKey(TAB)]: {
        ...emptyPanelHistory(),
        entries: [
          {
            kind: 'sentence',
            id: 'saved-sentence',
            sentence: SENTENCE,
            clickedWord: '',
            status: 'loaded',
            chinese: '猫很快追老鼠。',
            chineseLanguage: 'zh-Hans',
            errorMessage: '',
            words: [],
            ...overrides,
          },
        ],
      },
    })
  }

  const sentByType = (type: string) =>
    send.mock.calls.filter(([message]) => message.type === type)

  const switchPrefs = (effective: 'zh-Hans' | 'en', switchEnabled?: boolean) => ({
    success: true,
    data: {
      ...preferencesData(effective),
      ...(switchEnabled === undefined
        ? {}
        : {
            explanationLanguageSwitch: {
              value: switchEnabled,
              effective: switchEnabled,
              editable: true,
            },
          }),
    },
  })

  const wordReply = (word: string, language: 'zh-Hans' | 'en') => ({
    success: true,
    ecp:
      language === 'en'
        ? {
            Id: `word-${word}`,
            English: word,
            Chinese: '',
            Pronunciation: '',
            ExplanationLanguage: 'en',
            Senses: [{ pos: 'noun', gloss: `meaning of ${word}` }],
          }
        : {
            Id: `word-${word}`,
            English: word,
            Chinese: `中文-${word}`,
            Pronunciation: '',
            ExplanationLanguage: 'zh-Hans',
          },
  })

  const mockRecoverySend = (options: {
    getPreferences: () => unknown | Promise<unknown>
    learningAccess?: () => unknown
    translateSentenceWithWords?: () => unknown
  }) => {
    send.mockImplementation(
      async (message: {
        type: string
        word?: string
        explanationLanguage?: string
      }) => {
        if (message.type === 'learningAccess') {
          return options.learningAccess
            ? options.learningAccess()
            : { access: 'signed-in', subject: 'user-a' }
        }
        if (message.type === 'getPreferences') {
          return options.getPreferences()
        }
        if (message.type === 'getOneWord') {
          return wordReply(
            message.word!,
            (message.explanationLanguage as 'zh-Hans' | 'en') ?? 'zh-Hans'
          )
        }
        if (message.type === 'recordWordLookup') {
          return { success: true, queryCount: 1, known: false }
        }
        if (
          message.type === 'translateSentenceWithWords' &&
          options.translateSentenceWithWords
        ) {
          return options.translateSentenceWithWords()
        }
        if (message.type === 'translateWordInContext') {
          return { success: true, chinese: '老鼠' }
        }
        return { success: true }
      }
    )
  }

  it('follows the live language authority without remounting and fences inactive documents', async () => {
    seedSentence()
    mockRecoverySend({ getPreferences: () => preferences('zh-Hans') })
    const top = { frameId: 0, documentId: 'top' }
    const child = { frameId: 4, documentId: 'child' }
    const receivers = { top: 'en', child: 'zh-Hans' }
    let active: keyof typeof receivers = 'child'
    const late = deferred<void>()
    let holdRead = false
    const refreshed: string[] = []
    tabsSend().mockImplementation(async (_tab, message, options) => {
      const receiver = options?.frameId === 0 ? active : 'top'
      if (message.action === 'refreshExplanationLanguagePreferences') {
        refreshed.push(receiver)
        return { ok: true, data: preferencesData('zh-Hans') }
      }
      if (message.action === 'setCurrentExplanationLanguage') {
        receivers[receiver] = message.explanationLanguage
        return { success: true }
      }
      if (message.action === 'getCurrentExplanationLanguage') {
        const result = { explanationLanguage: receivers[receiver],
          ...(receiver === 'child' && { documentId: child.documentId }) }
        if (holdRead) await late.promise
        return result
      }
    })
    render(<SidePanel />)
    await waitFor(async () => expect(await pressed('Simplified Chinese')).toBe('true'))
    expect(refreshed).toEqual(['child'])
    fireEvent.click(screen.getByRole('button', { name: 'English' }))
    expect(receivers.child).toBe('en')
    receivers.child = 'zh-Hans'
    await hear(changed('zh-Hans'), TAB, child)
    expect(await pressed('Simplified Chinese')).toBe('true')
    await hear(changed('en'), TAB, top)
    expect(await pressed('Simplified Chinese')).toBe('true')
    holdRead = true
    await act(async () => activatedListeners.forEach(l => l({ tabId: TAB })))
    holdRead = false
    active = 'top'
    await hear({ type: 'explanationLanguageAuthorityChanged' }, TAB, top)
    await act(async () => late.resolve())
    await hear(changed('zh-Hans'), TAB, child)
    expect(await pressed('English')).toBe('true')
    await act(async () => clickSentenceWord(SENTENCE, 'mice'))
    await expectCountedLookup('mice', 'en')

    send.mockClear()
    active = 'child'
    await hear({ type: 'explanationLanguageAuthorityChanged' }, TAB, top)
    expect(await pressed('Simplified Chinese')).toBe('true')
    await act(async () => clickSentenceWord(SENTENCE, 'Cats'))
    await expectCountedLookup('cats', 'zh-Hans')
  })

  const expectCountedLookup = async (word: string, language: 'zh-Hans' | 'en') => {
    await waitFor(() =>
      expect(sentByType('getOneWord')).toEqual([
        [
          expect.objectContaining({
            type: 'getOneWord',
            word,
            explanationLanguage: language,
          }),
        ],
      ])
    )
    await waitFor(() =>
      expect(sentByType('recordWordLookup')).toEqual([
        [expect.objectContaining({ type: 'recordWordLookup', wordId: `word-${word}` })],
      ])
    )
  }

  const publishZhHansCache = async () => {
    await act(async () => {
      installed.fireStorageChange(
        { [PREFERENCES_CACHE_KEY]: { newValue: cached(preferencesData('zh-Hans')) } },
        'local'
      )
    })
  }

  // A cache write whose account cannot be confirmed hides the switch.
  const hideSwitchOnUnconfirmedCache = async () => {
    await publishZhHansCache()
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Explanation language' })).toBeNull()
    )
  }

  it.each([
    {
      label: 'temporary English tab choice with a Chinese preference',
      tabChoice: 'en' as const,
      expectedButton: 'English',
      expectedLanguage: 'en' as const,
    },
    {
      label: 'empty tab choice following the confirmed Chinese preference',
      tabChoice: undefined,
      expectedButton: 'Simplified Chinese',
      expectedLanguage: 'zh-Hans' as const,
    },
  ])(
    'recovers on focus after unconfirmed cache loss with $label, absorbs page lookups, and sends no requests on focus alone',
    async ({ tabChoice, expectedButton, expectedLanguage }) => {
      let accountSubject: string | null = 'user-a'
      const order: string[] = []
      mockRecoverySend({
        learningAccess: () =>
          accountSubject
            ? { access: 'signed-in', subject: accountSubject }
            : { access: 'signed-out' },
        getPreferences: () => {
          order.push('preferences')
          return switchPrefs('zh-Hans')
        },
        translateSentenceWithWords: () => ({
          success: true,
          chinese: '猫很快追老鼠。',
          words: [{ word: 'cats', chinese: '猫' }],
        }),
      })
      tabsSend().mockImplementation(async (tabId: number, message: { action: string }) => {
        if (message.action === 'getCurrentExplanationLanguage') {
          order.push('tab')
          return tabValue[tabId] === undefined
            ? { switchEnabled: true }
            : { explanationLanguage: tabValue[tabId], switchEnabled: true }
        }
        return { success: true }
      })

      render(<SidePanel />)
      await waitFor(async () =>
        expect(await pressed('Simplified Chinese')).toBe('true')
      )

      // Simulate a cache event whose account ownership cannot be confirmed.
      accountSubject = null
      await hideSwitchOnUnconfirmedCache()

      // Restore account/server responses and set tab choice without a new cache event.
      accountSubject = 'user-a'
      tabValue[TAB] = tabChoice
      order.length = 0
      send.mockClear()
      tabsSend().mockClear()

      // Overlapping focus and visibility return coalesce into one sequenced refresh.
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        })
        document.dispatchEvent(new Event('visibilitychange'))
      })

      await waitFor(async () =>
        expect(await pressed(expectedButton)).toBe('true')
      )
      expect(order).toEqual(['preferences', 'tab'])
      expect(sentByType('getPreferences')).toHaveLength(1)
      expect(sentByType('getOneWord')).toHaveLength(0)
      expect(sentByType('translateSentence')).toHaveLength(0)
      expect(sentByType('translateSentenceWithWords')).toHaveLength(0)
      expect(sentByType('updatePreferences')).toHaveLength(0)

      // Page lookup absorption and sentence translation still work when requested.
      await act(async () => {
        installed.fireStorageChange(
          {
            [latestPageWordKey(TAB)]: {
              newValue: {
                word: 'cats',
                ecp: wordReply('cats', 'zh-Hans').ecp,
                createdAt: 1,
                eventId: 'evt-page-word',
              },
            },
          },
          'session'
        )
      })
      await screen.findByTestId('sidepanel-card-cats')
      await act(async () => {
        installed.fireStorageChange(
          {
            [pendingSentenceKey(TAB)]: {
              newValue: {
                word: '',
                sentence: SENTENCE,
                createdAt: 2,
                eventId: 'evt-sentence',
              },
            },
          },
          'session'
        )
      })
      await screen.findByText('猫很快追老鼠。')

      // Click a different word in the sentence original.
      clickSentenceWord(SENTENCE, 'mice')
      await waitFor(() =>
        expect(sentByType('getOneWord')).toEqual([
          [
            expect.objectContaining({
              type: 'getOneWord',
              word: 'mice',
              explanationLanguage: expectedLanguage,
            }),
          ],
        ])
      )
      expect(await screen.findByTestId('sidepanel-card-mice')).toBeVisible()
    }
  )

  it('keeps switching absent when disabled on server, ignores delayed enabled tab replies, and preserves stale tab choice and English cards', async () => {
    seedSentence({
      chinese: 'Cats chase mice fast.',
      chineseLanguage: 'en',
      words: [
        {
          word: 'cats',
          key: 'cats',
          explanationLanguage: 'en',
          dictionaryStatus: 'loaded',
          contextStatus: 'loaded',
          contextChinese: 'felines',
          senses: [{ pos: 'noun', gloss: 'domestic felines' }],
        },
      ],
    })
    tabValue[TAB] = 'en'
    let resolveDelayedTab!: (value: unknown) => void
    let tabCalls = 0
    let switchAllowed = false
    let failPrefs = true

    mockRecoverySend({
      getPreferences: () =>
        failPrefs ? { success: false } : switchPrefs('zh-Hans', switchAllowed),
    })
    tabsSend().mockImplementation((_tabId: number, message: { action: string }) => {
      if (message.action === 'getCurrentExplanationLanguage') {
        tabCalls++
        if (tabCalls === 1) {
          return new Promise(resolve => {
            resolveDelayedTab = resolve
          })
        }
        return Promise.resolve({ explanationLanguage: 'en', switchEnabled: true })
      }
      return Promise.resolve({ success: true })
    })

    render(<SidePanel />)
    await screen.findByText('Cats chase mice fast.')
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(1))
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()

    // Unavailable policy read keeps switching absent.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(2))
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()

    // Restore server with switching disabled. No broadcast yet, so the
    // outstanding tab read is still the current one.
    failPrefs = false
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(3))
    await waitFor(() => expect(resolveDelayedTab).toBeDefined())

    await act(async () => {
      resolveDelayedTab({ explanationLanguage: 'en', switchEnabled: true })
    })
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)

    await hear(
      { type: 'currentExplanationLanguageChanged', explanationLanguage: 'en', switchEnabled: true },
      TAB
    )
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()
    expect(sentToTab('setCurrentExplanationLanguage')).toHaveLength(0)

    // Existing English card stays intact and new nested word uses confirmed account language.
    expect(screen.getByText('Cats chase mice fast.')).toBeVisible()
    expect(screen.getByText('domestic felines')).toBeVisible()
    clickSentenceWord(SENTENCE, 'mice')
    await expectCountedLookup('mice', 'zh-Hans')
    expect(screen.getByText('中文-mice')).toBeVisible()
    expect(screen.getByText('domestic felines')).toBeVisible()
  })

  it('fences stale account preference replies and stale tab replies after newer broadcasts', async () => {
    seedSentence()
    let resolveStalePrefs!: (value: unknown) => void
    let prefsCall = 0
    let resolveTab!: (value: unknown) => void

    mockRecoverySend({
      getPreferences: () => {
        prefsCall++
        if (prefsCall === 1) {
          return new Promise(resolve => {
            resolveStalePrefs = resolve
          })
        }
        return switchPrefs('zh-Hans', true)
      },
    })
    tabsSend().mockImplementation((_tabId: number, message: { action: string }) => {
      if (message.action === 'getCurrentExplanationLanguage') {
        return new Promise(resolve => {
          resolveTab = resolve
        })
      }
      return Promise.resolve({ success: true })
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(resolveStalePrefs).toBeDefined())

    // Account changes before the first read settles.
    await hear({ action: 'accountChanged' }, TAB)
    await act(async () => {
      resolveStalePrefs(switchPrefs('en', true))
    })
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()

    // Focus triggers a fresh read for the new account; a newer tab broadcast beats the delayed tab reply.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(prefsCall).toBe(2))
    await hear({ ...changed('en'), switchEnabled: true }, TAB)
    await act(async () => {
      resolveTab({ explanationLanguage: 'zh-Hans', switchEnabled: true })
    })

    await waitFor(async () => expect(await pressed('English')).toBe('true'))
    clickSentenceWord(SENTENCE, 'mice')
    await expectCountedLookup('mice', 'en')
  })

  it('shows the Explanations alert on a failed word click, sends zero lookups until retry succeeds, and clears the alert', async () => {
    seedSentence()
    let failPrefs = true
    mockRecoverySend({
      getPreferences: () =>
        failPrefs ? { success: false } : switchPrefs('zh-Hans', false),
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(1))
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()

    // Clicking a word when recovery fails shows the alert even with the switch absent.
    clickSentenceWord(SENTENCE, 'mice')
    expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ALERT)
    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()
    expect(sentByType('getOneWord')).toHaveLength(0)
    expect(sentByType('recordWordLookup')).toHaveLength(0)

    // Restoring preferences and clicking again retries, clears the alert, and runs one counted lookup.
    failPrefs = false
    clickSentenceWord(SENTENCE, 'mice')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    await expectCountedLookup('mice', 'zh-Hans')
  })

  it('follows the signed-out path on recovery with zero dictionary or translation requests', async () => {
    seedSentence()
    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'getPreferences') {
        return { success: false, sessionExpired: true, error: 'Not signed in' }
      }
      return { success: true }
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(1))
    await act(async () => {
      await Promise.resolve()
    })

    // Focus recovery while signed out reads preferences again and sends no lookup.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(2))

    // Explicit word click while signed out reads again, still with no lookup or alert.
    await act(async () => {
      clickSentenceWord(SENTENCE, 'mice')
    })
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(3))

    expect(
      screen.queryByRole('group', { name: 'Explanation language' })
    ).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sentByType('getOneWord')).toHaveLength(0)
    expect(sentByType('recordWordLookup')).toHaveLength(0)
    expect(sentByType('translateSentence')).toHaveLength(0)
    expect(sentByType('translateSentenceWithWords')).toHaveLength(0)
    expect(sentByType('translateWordInContext')).toHaveLength(0)
  })

  it('waits to look up a clicked word until the recovery tab read settles', async () => {
    seedSentence()
    tabValue[TAB] = 'en'
    let accountSubject: string | null = 'user-a'
    let resolveRecoveryTab!: (value: unknown) => void
    let tabReads = 0
    mockRecoverySend({
      learningAccess: () =>
        accountSubject
          ? { access: 'signed-in', subject: accountSubject }
          : { access: 'signed-out' },
      getPreferences: () => switchPrefs('zh-Hans', true),
    })
    tabsSend().mockImplementation((_tabId: number, message: { action: string }) => {
      if (message.action === 'getCurrentExplanationLanguage') {
        tabReads++
        if (tabReads === 1) {
          return Promise.resolve({ explanationLanguage: 'en', switchEnabled: true })
        }
        return new Promise(resolve => {
          resolveRecoveryTab = resolve
        })
      }
      return Promise.resolve({ success: true })
    })

    render(<SidePanel />)
    await waitFor(async () => expect(await pressed('English')).toBe('true'))

    accountSubject = null
    await hideSwitchOnUnconfirmedCache()

    accountSubject = 'user-a'
    const prefsBefore = sentByType('getPreferences').length
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() =>
      expect(sentByType('getPreferences').length).toBe(prefsBefore + 1)
    )
    await waitFor(() => expect(resolveRecoveryTab).toBeDefined())
    expect(screen.queryByRole('button', { name: 'English' })).toBeNull()

    clickSentenceWord(SENTENCE, 'mice')
    expect(sentByType('getOneWord')).toHaveLength(0)
    expect(sentByType('recordWordLookup')).toHaveLength(0)

    await act(async () => {
      resolveRecoveryTab({ switchEnabled: true })
    })
    await expectCountedLookup('mice', 'zh-Hans')
  })

  it('drops a previous account tab reply and refreshes the tab when the replacement account confirms', async () => {
    seedSentence()
    const tabReads: Array<(value: unknown) => void> = []
    mockRecoverySend({
      getPreferences: () => switchPrefs('zh-Hans', true),
    })
    tabsSend().mockImplementation((_tabId: number, message: { action: string }) => {
      if (message.action === 'getCurrentExplanationLanguage') {
        return new Promise(resolve => {
          tabReads.push(resolve)
        })
      }
      return Promise.resolve({ success: true })
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(tabReads).toHaveLength(1))
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(1))

    await hear({ action: 'accountChanged' }, TAB)
    await act(async () => {
      tabReads[0]({ explanationLanguage: 'en', switchEnabled: true })
    })
    expect(screen.queryByRole('button', { name: 'English' })).toBeNull()

    await act(async () => {
      installed.fireStorageChange(
        {
          [PREFERENCES_CACHE_KEY]: {
            newValue: cached({
              ...preferencesData('zh-Hans'),
              explanationLanguageSwitch: { value: true, effective: true, editable: true },
            }),
          },
        },
        'local'
      )
    })
    await waitFor(() => expect(tabReads).toHaveLength(2))
    expect(
      screen.queryByRole('button', { name: 'English' })?.getAttribute('aria-pressed')
    ).not.toBe('true')

    await act(async () => {
      tabReads[1]({ switchEnabled: true })
    })
    await waitFor(async () => expect(await pressed('Simplified Chinese')).toBe('true'))
    clickSentenceWord(SENTENCE, 'mice')
    await expectCountedLookup('mice', 'zh-Hans')
  })

  it('stays quiet after a confirmed cache recovery until another word click fails', async () => {
    seedSentence()
    let failPrefs = true
    let accountSubject: string | null = 'user-a'
    mockRecoverySend({
      learningAccess: () =>
        accountSubject
          ? { access: 'signed-in', subject: accountSubject }
          : { access: 'signed-out' },
      getPreferences: () =>
        failPrefs ? { success: false } : switchPrefs('zh-Hans', true),
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(sentByType('getPreferences')).toHaveLength(1))

    clickSentenceWord(SENTENCE, 'mice')
    expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ALERT)

    failPrefs = false
    await publishZhHansCache()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    await waitFor(async () => expect(await pressed('Simplified Chinese')).toBe('true'))

    accountSubject = null
    await hideSwitchOnUnconfirmedCache()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a fenced word-click recovery after the account changes', async () => {
    seedSentence()
    let prefsCalls = 0
    let resolveHung!: (value: unknown) => void
    mockRecoverySend({
      getPreferences: () => {
        prefsCalls++
        if (prefsCalls < 3) return { success: false }
        return new Promise(resolve => {
          resolveHung = resolve
        })
      },
    })

    render(<SidePanel />)
    await screen.findByText(SENTENCE)
    await waitFor(() => expect(prefsCalls).toBe(1))

    clickSentenceWord(SENTENCE, 'mice')
    expect(await screen.findByRole('alert')).toHaveTextContent(LOAD_ALERT)

    clickSentenceWord(SENTENCE, 'mice')
    await waitFor(() => expect(resolveHung).toBeDefined())

    await hear({ action: 'accountChanged' }, TAB)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())

    await act(async () => {
      resolveHung({ success: false })
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sentByType('getOneWord')).toHaveLength(0)
  })
})
