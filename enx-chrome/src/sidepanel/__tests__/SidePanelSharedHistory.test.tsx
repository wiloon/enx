import { act, fireEvent, render, waitFor, within } from '@testing-library/react'

jest.mock('@/config/env', () => ({
  config: {
    frontendBaseUrl: 'http://localhost:3000',
  },
}))

// These tests count background messages; the language query is stubbed.
jest.mock('@/lib/assumedLanguageQuery', () => ({
  assumedLanguage: async () => 'zh-Hans',
}))
jest.mock('@/services/api', () => ({
  sendMessageToBackground: jest.fn(),
}))

import { sendMessageToBackground } from '@/services/api'
import { pendingSentenceKey } from '@/lib/sidePanel'
import { READING_SESSION_KEY } from '@/lib/readingPositions'
import { sentenceSource } from '@/test/sentenceSource'
import { deferred } from '@/test/deferred'
import {
  emptyPanelHistory,
  panelHistoryKey,
  type StoredPanelHistory,
} from '@/lib/panelHistoryStore'
import {
  PANEL_REQUEST_TIMEOUT_MS,
  PANEL_TIMEOUT_ERROR_MESSAGE,
  sentenceCardId,
} from '@/lib/panelHistory'
import SidePanel from '../SidePanel'
import type { SentencePinSession } from '@/lib/messageContract'

// The current-language switch has its own test and sends its own messages.
jest.mock('../CurrentExplanationLanguage', () => () => null)
jest.mock('@/hooks/usePanelExplanationLanguage', () => jest.requireActual('@/test/fakePanelExplanationLanguage'))

const PANEL_TAB_ID = 7
const PENDING_SENTENCE_STORAGE_KEY = pendingSentenceKey(PANEL_TAB_ID)
const HISTORY_KEY = panelHistoryKey(PANEL_TAB_ID)

const mockSendMessage = sendMessageToBackground as jest.Mock

type StorageChangeListener = (
  changes: { [key: string]: chrome.storage.StorageChange },
  areaName: string
) => void

const loadedSentence = (text: string, i: number) => ({
  kind: 'sentence' as const,
  id: sentenceCardId(`${text} ${i}`),
  sentence: `${text} ${i}`,
  clickedWord: '',
  status: 'loaded' as const,
  chinese: `译${i}`,
  errorMessage: '',
  words: [],
})

const loadedWord = {
  kind: 'word',
  word: 'cats',
  key: 'cats',
  dictionaryStatus: 'loaded',
  contextStatus: 'none',
  dictionaryChinese: '猫',
} as const

describe('SidePanel shared history (ADR-090)', () => {
  let storageChangeListeners: StorageChangeListener[]
  const fireStorageChange: StorageChangeListener = (changes, areaName) => {
    storageChangeListeners.forEach(listener => listener(changes, areaName))
  }

  let sessionBag: Record<string, unknown>
  let eventIdSeq = 0
  const nextEventId = () => `evt-${++eventIdSeq}`

  const seedSession = (data: Record<string, unknown>) => {
    Object.assign(sessionBag, data)
  }

  const mountPanel = () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const view = render(<SidePanel />, { container: root })
    return { root, ...view }
  }

  const publishSentence = (
    sentence: string,
    source?: ReturnType<typeof sentenceSource>
  ) => {
    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence,
              word: '',
              ...(source ? { source } : {}),
              createdAt: Date.now(),
              eventId: nextEventId(),
            },
          },
        },
        'session'
      )
    })
  }

  const locateError = 'Sentence location unavailable.'
  const locateSentence = 'Cats are great pets.'

  const clickLocate = async (root: HTMLElement) => {
    await act(async () => {
      fireEvent.click(
        within(root).getByRole('button', { name: 'Locate in article' })
      )
    })
  }

  const showFailedLocate = async (root: HTMLElement) => {
    mockSendMessage.mockResolvedValueOnce({ success: false })
    await clickLocate(root)
    expect(within(root).getByText(locateError)).toBeInTheDocument()
  }

  const mountLoadedSentence = async () => {
    const panel = mountPanel()
    await within(panel.root).findByTestId('sidepanel-empty-state')
    publishSentence(locateSentence, sentenceSource(locateSentence))
    await within(panel.root).findByTestId('sidepanel-chinese')
    return panel
  }

  const mountFailedLocate = async () => {
    const panel = await mountLoadedSentence()
    await showFailedLocate(panel.root)
    return panel
  }

  afterEach(() => { delete process.env.VITE_PINNED_SENTENCES_ENABLED })

  beforeEach(() => {
    jest.clearAllMocks()
    window.history.replaceState({}, '', `/sidepanel.html?tabId=${PANEL_TAB_ID}`)
    storageChangeListeners = []
    sessionBag = {}
    eventIdSeq = 0
    document.body.innerHTML = ''
    CSS.highlights.clear()
    ;(chrome.storage.session.get as jest.Mock).mockImplementation(
      async (keys?: string | string[] | Record<string, unknown> | null) => {
        if (keys == null) return { ...sessionBag }
        if (typeof keys === 'string') {
          return keys in sessionBag ? { [keys]: sessionBag[keys] } : {}
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {}
          for (const k of keys) {
            if (k in sessionBag) out[k] = sessionBag[k]
          }
          return out
        }
        const out: Record<string, unknown> = { ...keys }
        for (const k of Object.keys(keys)) {
          if (k in sessionBag) out[k] = sessionBag[k]
        }
        return out
      }
    )
    ;(chrome.storage.session.set as jest.Mock).mockImplementation(
      async (items: Record<string, unknown>) => {
        const changes: { [key: string]: chrome.storage.StorageChange } = {}
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: sessionBag[key], newValue: value }
          sessionBag[key] = value
        }
        fireStorageChange(changes, 'session')
      }
    )
    ;(chrome.storage.session.remove as jest.Mock).mockImplementation(
      async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys]
        const changes: { [key: string]: chrome.storage.StorageChange } = {}
        for (const key of list) {
          changes[key] = { oldValue: sessionBag[key], newValue: undefined }
          delete sessionBag[key]
        }
        fireStorageChange(changes, 'session')
      }
    )
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.tabs.get as jest.Mock).mockResolvedValue({ id: PANEL_TAB_ID })
    ;(chrome.storage.onChanged.addListener as jest.Mock).mockImplementation(
      (listener: StorageChangeListener) => {
        storageChangeListeners.push(listener)
      }
    )
    ;(chrome.storage.onChanged.removeListener as jest.Mock).mockImplementation(
      (listener: StorageChangeListener) => {
        storageChangeListeners = storageChangeListeners.filter(
          item => item !== listener
        )
      }
    )
    const heldLocks = new Set<string>()
    const lockWaiters = new Map<string, Array<() => void>>()
    const releaseWaiter = (name: string) => {
      const next = lockWaiters.get(name)?.shift()
      if (next) next()
      else heldLocks.delete(name)
    }
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: jest.fn(
          async (
            name: string,
            optionsOrCallback:
              { signal?: AbortSignal } | (() => Promise<unknown>),
            maybeCallback?: () => Promise<unknown>
          ) => {
            const callback =
              typeof optionsOrCallback === 'function'
                ? optionsOrCallback
                : maybeCallback!
            if (heldLocks.has(name)) {
              await new Promise<void>(resolve => {
                const q = lockWaiters.get(name) ?? []
                q.push(resolve)
                lockWaiters.set(name, q)
              })
            } else {
              heldLocks.add(name)
            }
            try {
              return await callback()
            } finally {
              releaseWaiter(name)
            }
          }
        ),
      },
    })
    mockSendMessage.mockResolvedValue({
      success: true,
      chinese: '猫是很棒的宠物。',
    })
  })

  it('one pending sentence → one translateSentence; both panels show the card', async () => {
    const source = sentenceSource('Cats are great pets.')
    const panelA = mountPanel()
    const panelB = mountPanel()
    await within(panelA.root).findByTestId('sidepanel-empty-state')
    await within(panelB.root).findByTestId('sidepanel-empty-state')

    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: 'Cats are great pets.',
              word: '',
              source,
              createdAt: Date.now(),
              eventId: nextEventId(),
            },
          },
        },
        'session'
      )
    })

    await waitFor(() => {
      expect(
        within(panelA.root).getByTestId('sidepanel-sentence')
      ).toHaveTextContent('Cats are great pets.')
      expect(
        within(panelB.root).getByTestId('sidepanel-sentence')
      ).toHaveTextContent('Cats are great pets.')
    })
    await waitFor(() => {
      expect(
        within(panelA.root).getByTestId('sidepanel-chinese')
      ).toHaveTextContent('猫是很棒的宠物。')
      expect(
        within(panelB.root).getByTestId('sidepanel-chinese')
      ).toHaveTextContent('猫是很棒的宠物。')
    })

    const locate = within(panelA.root).getByRole('button', {
      name: 'Locate in article',
    })
    mockSendMessage.mockResolvedValueOnce({ success: false })
    fireEvent.click(locate)
    expect(mockSendMessage).toHaveBeenCalledWith({
      type: 'locateSentence',
      source,
      sentence: 'Cats are great pets.',
    })
    await within(panelA.root).findByText('Sentence location unavailable.')

    const translateCalls = mockSendMessage.mock.calls.filter(
      ([message]) => message?.type === 'translateSentence'
    )
    expect(translateCalls).toHaveLength(1)
    expect(translateCalls[0][0]).not.toHaveProperty('source')
    expect(
      (sessionBag[HISTORY_KEY] as StoredPanelHistory).entries[0]
    ).toMatchObject({ source })
  })

  it('clears the Locate error after a successful Locate', async () => {
    const panel = await mountFailedLocate()

    mockSendMessage.mockResolvedValueOnce({ success: true })
    await clickLocate(panel.root)
    expect(within(panel.root).queryByText(locateError)).toBeNull()
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'shows history and sends Locate for pins=%s, positions=%s',
    async (pinsOn, positionsOn) => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = String(pinsOn)
      process.env.VITE_READING_POSITIONS_ENABLED = String(positionsOn)
      const sentence = loadedSentence('The chapter ends on page', 12)
      const source = sentenceSource(sentence.sentence)
      seedSession({
        [HISTORY_KEY]: {
          ...emptyPanelHistory(),
          entries: [
            loadedWord,
            { ...sentence, source },
          ],
        } satisfies StoredPanelHistory,
      })
      try {
        const { root } = mountPanel()
        const panel = within(root)
        expect(await panel.findByText(sentence.chinese)).toBeVisible()
        expect(panel.getByText(loadedWord.dictionaryChinese)).toBeVisible()
        expect(panel.getByText(sentence.sentence)).toBeVisible()
        await clickLocate(root)
        expect(mockSendMessage).toHaveBeenLastCalledWith({
          type: 'locateSentence',
          sentence: sentence.sentence,
          source,
        })
      } finally {
        delete process.env.VITE_PINNED_SENTENCES_ENABLED
        delete process.env.VITE_READING_POSITIONS_ENABLED
      }
    }
  )

  const serverPinId = '5a15ac7e-8b30-4f3e-a227-e393b6091653'
  const pinRequests = () => mockSendMessage.mock.calls.flatMap(([message]) =>
    message.type === 'pinSentence' ? [message] : []
  )
  const pinButton = (root: HTMLElement) =>
    within(root).findByRole('button', { name: 'Pin', exact: true })

  const holdFirstPinReply = () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    const held = deferred<unknown>()
    mockSendMessage.mockImplementation(async message => {
      if (message.type === 'getSentencePinSession') return { owner: 'user-a', binding: 'login' }
      if (message.type === 'pinSentence') return pinRequests().length === 1
        ? held.promise : { ok: true, pinId: serverPinId }
      return { success: true, chinese: '译文' }
    })
    return held
  }

  const reopenForPinRefresh = async (clearBeforeEntry = false) => {
    const saved = holdFirstPinReply()
    const first = await mountLoadedSentence()
    fireEvent.click(await pinButton(first.root))
    await act(async () => saved.resolve({ ok: true, pinId: serverPinId }))
    const panel = within(first.root)
    expect(await panel.findByRole('button', { name: 'Pinned' })).toBeDisabled()
    if (clearBeforeEntry) {
      fireEvent.click(panel.getByTestId('sidepanel-clear-all'))
      await panel.findByTestId('sidepanel-undo-clear')
    }
    first.unmount()

    const listing = deferred<unknown>()
    const send = mockSendMessage.getMockImplementation()!
    mockSendMessage.mockImplementation(message => message.type === 'listSentencePinIds'
      ? listing.promise : send(message))
    const reopened = mountPanel()
    await waitFor(() => expect(mockSendMessage).toHaveBeenCalledWith({
      type: 'listSentencePinIds', binding: 'login',
    }))
    return { ...reopened, listing }
  }

  it('retires a removed pin and uses a fresh request ID on the next save', async () => {
    const { root, listing } = await reopenForPinRefresh()
    await act(async () => listing.resolve([]))
    fireEvent.click(await pinButton(root))
    expect(await within(root).findByRole('button', { name: 'Pinned' })).toBeDisabled()
    const [original, savedAgain] = pinRequests()
    expect(savedAgain.source).toEqual(original.source)
    expect(savedAgain.requestId).not.toBe(original.requestId)
  })

  it.each([null, { pins: [] }, ['invalid']])('preserves Pinned on an unusable list reply (%j)', async reply => {
    const { root, listing } = await reopenForPinRefresh()
    await act(async () => listing.resolve(reply))
    expect(await within(root).findByRole('button', { name: 'Pinned' })).toBeDisabled()
  })

  it.each([true, false])('reconciles the Undo card when Clear precedes entry=%s', async clearBeforeEntry => {
    const { root, listing } = await reopenForPinRefresh(clearBeforeEntry)
    const panel = within(root)
    if (!clearBeforeEntry) {
      fireEvent.click(await panel.findByTestId('sidepanel-clear-all'))
    }
    const undo = await panel.findByTestId('sidepanel-undo-clear')
    if (clearBeforeEntry) fireEvent.click(undo)
    await act(async () => listing.resolve([]))
    if (!clearBeforeEntry) fireEvent.click(undo)
    expect(await pinButton(root)).toBeEnabled()
  })

  it('keeps a newer confirmed save when an older refresh finishes', async () => {
    const { listing } = await reopenForPinRefresh()
    const secondListing = deferred<unknown>()
    const send = mockSendMessage.getMockImplementation()!
    mockSendMessage.mockImplementation(message => message.type === 'listSentencePinIds'
      ? secondListing.promise : send(message))
    const second = mountPanel()
    await within(second.root).findByRole('button', { name: 'Pinned' })
    await act(async () => secondListing.resolve([]))
    fireEvent.click(await pinButton(second.root))
    const pinned = await within(second.root).findByRole('button', { name: 'Pinned' })
    await act(async () => listing.resolve([]))
    expect(pinned).toBeInTheDocument()
    expect(pinned).toBeDisabled()
  })

  it('keeps confirmed history when the login is invalidated before the refresh returns', async () => {
    const { root, listing } = await reopenForPinRefresh()
    const send = mockSendMessage.getMockImplementation()!
    mockSendMessage.mockImplementation(async message => message.type === 'getSentencePinSession' ? null : send(message))
    await act(async () => {
      await chrome.storage.session.set({ [READING_SESSION_KEY]: null })
      listing.resolve([])
    })
    expect(within(root).getByText('Pinning is unavailable for this sentence.')).toBeVisible()
    expect(sessionBag[HISTORY_KEY]).toMatchObject({
      entries: [{ pin: { reply: { ok: true, pinId: serverPinId } } }],
    })
  })

  it('waits for the current login before showing pin controls or feedback', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    const initial = deferred<SentencePinSession>()
    const verified = deferred<SentencePinSession>()
    const signedOut = deferred<null>()
    const login = { owner: 'user-a', binding: 'login' }
    let sessionRead: Promise<SentencePinSession | null> = initial.promise
    mockSendMessage.mockImplementation(async message => {
      if (message.type === 'getSentencePinSession') return sessionRead
      if (message.type === 'pinSentence') return { ok: true, pinId: serverPinId }
      return { success: true, chinese: '译文' }
    })
    const { root } = await mountLoadedSentence()
    const panel = within(root)
    const unavailable = 'Pinning is unavailable for this sentence.'
    expect(panel.queryByRole('button', { name: 'Pin', exact: true })).toBeNull()
    expect(panel.queryByText(unavailable)).toBeNull()

    sessionRead = verified.promise
    await act(async () => {
      await chrome.storage.session.set({ [READING_SESSION_KEY]: login })
      initial.resolve(login)
    })
    expect(panel.queryByRole('button', { name: 'Pin', exact: true })).toBeNull()
    expect(panel.queryByText(unavailable)).toBeNull()

    await act(async () => verified.resolve(login))
    expect(panel.queryByText(unavailable)).toBeNull()
    fireEvent.click(await pinButton(root))
    expect(await panel.findByRole('button', { name: 'Pinned' })).toBeDisabled()

    sessionRead = signedOut.promise
    await act(async () => chrome.storage.session.remove(READING_SESSION_KEY))
    expect(panel.queryByRole('button', { name: 'Pinned' })).toBeNull()
    expect(panel.queryByText(unavailable)).toBeNull()
    await act(async () => signedOut.resolve(null))
    expect(panel.getByText(unavailable)).toBeVisible()
  })

  it('restores Pinned when the save reply arrives between Clear and Undo', async () => {
    const held = holdFirstPinReply()
    const { root } = await mountLoadedSentence()
    const panel = within(root)
    fireEvent.click(await pinButton(root))
    expect(await panel.findByRole('button', { name: 'Pinning…' })).toBeDisabled()
    fireEvent.click(panel.getByTestId('sidepanel-clear-all'))
    const undo = await panel.findByTestId('sidepanel-undo-clear')
    await act(async () => held.resolve({ ok: true, pinId: serverPinId }))
    fireEvent.click(undo)
    expect(await panel.findByRole('button', { name: 'Pinned' })).toBeDisabled()
    expect(pinRequests()).toHaveLength(1)
  })

  it('keeps the card Pinned and reports a position-only failure', async () => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    const held = holdFirstPinReply()
    const { root } = await mountLoadedSentence()
    fireEvent.click(await pinButton(root))
    await act(async () => held.resolve({ ok: true, pinId: serverPinId, positionFailed: true }))
    const panel = within(root)
    expect(await panel.findByRole('button', { name: 'Pinned' })).toBeDisabled()
    expect(panel.getByRole('status')).toHaveTextContent('Could not update the reading position.')
    expect(pinRequests()).toHaveLength(1)
  })

  it.each(['unusable reply', 'abandoned request', 'new source claim'])(
    'shares one retained save and handles a %s',
    async recovery => {
      const held = holdFirstPinReply()
      const first = await mountLoadedSentence()
      const second = mountPanel()
      const a = await pinButton(first.root)
      const b = await pinButton(second.root)
      await act(async () => {
        fireEvent.click(a)
        fireEvent.click(b)
      })
      expect(pinRequests()).toHaveLength(1)
      const [original] = pinRequests()
      expect(original).toMatchObject({
        source: sentenceSource(locateSentence),
        requestId: expect.any(String),
        occurredAt: expect.any(Number),
      })
      expect(await within(second.root).findByRole('button', { name: 'Pinning…' })).toBeDisabled()
      first.unmount()
      second.unmount()

      if (recovery === 'unusable reply') {
        await act(async () => held.resolve({ ok: true, pinId: 'invalid' }))
      } else if (recovery === 'abandoned request') {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + PANEL_REQUEST_TIMEOUT_MS + 1)
        try {
          const reopened = mountPanel()
          expect(await pinButton(reopened.root)).toBeEnabled()
          expect(pinRequests()).toEqual([original])
          fireEvent.click(await pinButton(reopened.root))
          expect(await within(reopened.root).findByRole('button', { name: 'Pinned' })).toBeDisabled()
          expect(pinRequests()).toEqual([original, original])
        } finally {
          clock.mockRestore()
        }
        return
      }
      const reopened = mountPanel()
      await within(reopened.root).findByTestId('sidepanel-chinese')
      const capture = sentenceSource(locateSentence, 50)
      capture.documentId = 'document-b'
      capture.anchor.sourceUrl = 'https://example.com/book/another-chapter'
      if (recovery === 'new source claim') {
        publishSentence(locateSentence, capture)
        await pinButton(reopened.root)
        await act(async () => held.resolve({ ok: true, pinId: serverPinId }))
        expect(await pinButton(reopened.root)).toBeEnabled()
      } else {
        expect(await within(reopened.root).findByText('Could not pin the sentence. Try again.')).toBeVisible()
      }
      expect(pinRequests()).toEqual([original])
      fireEvent.click(await pinButton(reopened.root))
      expect(await within(reopened.root).findByRole('button', { name: 'Pinned' })).toBeDisabled()
      if (recovery === 'new source claim') {
        expect(pinRequests()[1]).toMatchObject({ source: capture })
        expect(pinRequests()[1].requestId).not.toBe(original.requestId)
      } else {
        expect(pinRequests()).toEqual([original, original])
      }
      reopened.unmount()
      const restored = mountPanel()
      expect(await within(restored.root).findByRole('button', { name: 'Pinned' })).toBeDisabled()
      if (recovery === 'new source claim') {
        publishSentence(locateSentence, sentenceSource(locateSentence))
        expect(await pinButton(restored.root)).toBeEnabled()
        expect(pinRequests()).toHaveLength(2)
      }
    }
  )

  it.each(['unlocatable', 'incomplete', 'oversized'])(
    'shows pinning as unavailable for an %s source',
    async kind => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
      try {
        const { root } = mountPanel()
        await within(root).findByTestId('sidepanel-empty-state')
        const sentence = kind === 'oversized' ? 'é'.repeat(513) : locateSentence
        const source = sentenceSource(sentence)
        if (kind === 'incomplete') source.owner = undefined
        publishSentence(sentence, kind === 'unlocatable' ? undefined : source)
        expect(
          await within(root).findByText(
            'Pinning is unavailable for this sentence.'
          )
        ).toBeVisible()
        expect(
          within(root).queryByRole('button', { name: 'Pin', exact: true })
        ).toBeNull()
        expect(mockSendMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'pinSentence' })
        )
      } finally {
        delete process.env.VITE_PINNED_SENTENCES_ENABLED
      }
    }
  )

  it('hides per-card pinning with both flags off', async () => {
    const { root } = await mountLoadedSentence()
    const panel = within(root)
    expect(panel.getByText(locateSentence)).toBeVisible()
    expect(panel.queryByRole('button', { name: 'Pin', exact: true })).toBeNull()
    expect(
      panel.queryByText('Pinning is unavailable for this sentence.')
    ).toBeNull()
  })

  it('clears the Locate error when a resend replaces the source', async () => {
    const panel = await mountFailedLocate()

    const next = sentenceSource(locateSentence, 40)
    publishSentence(locateSentence, next)
    await waitFor(() => {
      expect(within(panel.root).queryByText(locateError)).toBeNull()
    })

    const before = mockSendMessage.mock.calls.length
    mockSendMessage.mockResolvedValueOnce({ success: true })
    await clickLocate(panel.root)
    const sent = mockSendMessage.mock.calls
      .slice(before)
      .filter(([message]) => message?.type === 'locateSentence')
    expect(sent).toEqual([
      [{ type: 'locateSentence', source: next, sentence: locateSentence }],
    ])
  })

  it('clears the Locate error when a resend omits the source', async () => {
    const panel = await mountFailedLocate()

    publishSentence(locateSentence)
    await waitFor(() => {
      expect(
        within(panel.root).queryByRole('button', { name: 'Locate in article' })
      ).toBeNull()
      expect(within(panel.root).queryByText(locateError)).toBeNull()
    })
    expect(
      within(panel.root).getByTestId('sidepanel-sentence')
    ).toHaveTextContent(locateSentence)
  })

  it('ignores a Locate reply after a resend replaces the source', async () => {
    const panel = await mountLoadedSentence()

    const pending = deferred<{ success: boolean }>()
    mockSendMessage.mockImplementation((message: { type?: string }) =>
      message?.type === 'locateSentence'
        ? pending.promise
        : Promise.resolve({ success: true, chinese: '猫是很棒的宠物。' })
    )
    await clickLocate(panel.root)
    expect(
      within(panel.root).getByRole('button', { name: 'Locate in article' })
    ).toBeDisabled()

    const next = sentenceSource(locateSentence, 40)
    publishSentence(locateSentence, next)
    await waitFor(() => {
      expect(
        (sessionBag[HISTORY_KEY] as StoredPanelHistory).entries[0]
      ).toMatchObject({ source: next })
    })
    const button = within(panel.root).getByRole('button', {
      name: 'Locate in article',
    })
    expect(button).toBeEnabled()

    await act(async () => {
      pending.resolve({ success: false })
      await pending.promise
    })
    expect(within(panel.root).queryByText(locateError)).toBeNull()

    const before = mockSendMessage.mock.calls.length
    const sent = deferred<{ success: boolean }>()
    mockSendMessage.mockImplementation((message: { type?: string }) =>
      message?.type === 'locateSentence'
        ? sent.promise
        : Promise.resolve({ success: true })
    )
    await clickLocate(panel.root)
    const calls = mockSendMessage.mock.calls
      .slice(before)
      .filter(([message]) => message?.type === 'locateSentence')
    expect(calls).toEqual([
      [{ type: 'locateSentence', source: next, sentence: locateSentence }],
    ])
    await act(async () => {
      sent.resolve({ success: false })
      await sent.promise
    })
    expect(within(panel.root).getByText(locateError)).toBeInTheDocument()
  })

  it('keeps the Locate error when the same source claim is stored again', async () => {
    const panel = await mountFailedLocate()

    const stored = JSON.parse(JSON.stringify(sessionBag[HISTORY_KEY]))
    act(() => {
      fireStorageChange({ [HISTORY_KEY]: { newValue: stored } }, 'session')
    })
    expect(within(panel.root).getByText(locateError)).toBeInTheDocument()
    expect(
      within(panel.root).getByRole('button', { name: 'Locate in article' })
    ).toBeEnabled()
  })

  it('mount claims a source with absorbed words and reopening sends no translation', async () => {
    const sentence = 'Cats are great pets.'
    const source = sentenceSource(sentence)
    seedSession({
      [HISTORY_KEY]: {
        ...emptyPanelHistory(),
        entries: [loadedWord],
      },
      [PENDING_SENTENCE_STORAGE_KEY]: {
        sentence,
        word: '',
        createdAt: 1,
        eventId: nextEventId(),
        source,
      },
    })
    mockSendMessage.mockResolvedValue({
      success: true,
      chinese: '猫是很棒的宠物。',
      words: [{ word: 'cats', chinese: '猫', why: '' }],
    })
    const panel = mountPanel()
    await within(panel.root).findByTestId('sidepanel-chinese')
    const calls = mockSendMessage.mock.calls.filter(
      ([message]) => message.type === 'translateSentenceWithWords'
    )
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).not.toHaveProperty('source')
    const history = sessionBag[HISTORY_KEY] as StoredPanelHistory
    expect(history.entries[0]).toMatchObject({ source, sourceClaimOrder: 1 })
    panel.unmount()
    const reopened = mountPanel()
    await within(reopened.root).findByTestId('sidepanel-chinese')
    expect(sessionBag[HISTORY_KEY]).toEqual(history)
    expect(
      mockSendMessage.mock.calls.filter(
        ([message]) => message.type === 'translateSentenceWithWords'
      )
    ).toHaveLength(1)
  })

  it('second panel mount after 5 claimed sentences shows all 5 and sends no messages', async () => {
    const history: StoredPanelHistory = {
      ...emptyPanelHistory(),
      entries: Array.from({ length: 5 }, (_, i) =>
        loadedSentence('Sentence', i)
      ),
      claimedSentenceEventIds: ['c0', 'c1', 'c2', 'c3', 'c4'],
      nextToken: 5,
    }
    seedSession({ [HISTORY_KEY]: history })

    const panelA = mountPanel()
    await waitFor(() =>
      expect(
        within(panelA.root).getAllByTestId('sidepanel-sentence')
      ).toHaveLength(5)
    )
    jest.clearAllMocks()

    const panelB = mountPanel()
    await waitFor(() =>
      expect(
        within(panelB.root).getAllByTestId('sidepanel-sentence')
      ).toHaveLength(5)
    )
    expect(
      within(panelB.root).queryByRole('button', { name: 'Locate in article' })
    ).toBeNull()
    expect(mockSendMessage).not.toHaveBeenCalled()
  })

  it('Clear in panel A shows Undo in panel B; Undo in B restores both', async () => {
    const panelA = mountPanel()
    const panelB = mountPanel()
    await within(panelA.root).findByTestId('sidepanel-empty-state')

    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: 'Cats are great pets.',
              word: '',
              createdAt: Date.now(),
              eventId: nextEventId(),
            },
          },
        },
        'session'
      )
    })

    await within(panelA.root).findByTestId('sidepanel-chinese')
    await within(panelB.root).findByTestId('sidepanel-chinese')

    fireEvent.click(within(panelA.root).getByTestId('sidepanel-clear-all'))

    await waitFor(() => {
      expect(
        within(panelA.root).getByTestId('sidepanel-empty-state')
      ).toBeInTheDocument()
      expect(
        within(panelB.root).getByTestId('sidepanel-empty-state')
      ).toBeInTheDocument()
      expect(
        within(panelB.root).getByTestId('sidepanel-undo-clear')
      ).toBeInTheDocument()
    })

    fireEvent.click(within(panelB.root).getByTestId('sidepanel-undo-clear'))

    await waitFor(() => {
      expect(
        within(panelA.root).getByTestId('sidepanel-chinese')
      ).toHaveTextContent('猫是很棒的宠物。')
      expect(
        within(panelB.root).getByTestId('sidepanel-chinese')
      ).toHaveTextContent('猫是很棒的宠物。')
    })
  })

  describe('request timeout, chains and overlapping actions', () => {
    const SENTENCE = 'Cats are great pets.'
    const countOf = (type: string) =>
      mockSendMessage.mock.calls.filter(([m]) => m?.type === type).length
    const fireSentence = (eventId: string, word = '') =>
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: SENTENCE,
              word,
              createdAt: Date.now(),
              eventId,
            },
          },
        },
        'session'
      )
    const failedSentenceHistory = (): StoredPanelHistory => ({
      ...emptyPanelHistory(),
      entries: [
        {
          kind: 'sentence',
          id: sentenceCardId(SENTENCE),
          sentence: SENTENCE,
          clickedWord: '',
          status: 'error',
          chinese: '',
          errorMessage: 'Translation service unavailable',
          words: [],
        },
      ],
      nextToken: 1,
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('owner page closed: the card becomes Retry on the other panel 120 s after it was sent, with no automatic resend', async () => {
      jest.useFakeTimers()
      mockSendMessage.mockImplementation(() => new Promise(() => {}))
      const panelA = mountPanel()
      const panelB = mountPanel()
      await within(panelA.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId()))
      await waitFor(() => {
        expect(
          within(panelB.root).getByTestId('sidepanel-loading')
        ).toBeInTheDocument()
      })
      expect(countOf('translateSentence')).toBe(1)

      act(() => panelA.unmount())
      await act(async () => {
        jest.advanceTimersByTime(PANEL_REQUEST_TIMEOUT_MS - 1)
      })
      expect(
        within(panelB.root).getByTestId('sidepanel-loading')
      ).toBeInTheDocument()

      await act(async () => {
        jest.advanceTimersByTime(1)
      })
      await waitFor(() =>
        expect(
          within(panelB.root).getByTestId('sidepanel-retry-sentence')
        ).toBeInTheDocument()
      )
      expect(
        within(panelB.root).getByTestId('sidepanel-error')
      ).toHaveTextContent(PANEL_TIMEOUT_ERROR_MESSAGE)
      expect(countOf('translateSentence')).toBe(1)
    })

    it('keeps the loading card visible when the timeout write fails', async () => {
      seedSession({
        [HISTORY_KEY]: {
          ...emptyPanelHistory(),
          entries: [
            {
              ...failedSentenceHistory().entries[0],
              status: 'loading',
              errorMessage: '',
              token: 1,
              startedAt: Date.now() - PANEL_REQUEST_TIMEOUT_MS,
            },
          ],
        },
      })
      ;(chrome.storage.session.set as jest.Mock).mockRejectedValue(
        new Error('write failed')
      )
      const log = jest.spyOn(console, 'error').mockImplementation(() => {})
      const panel = mountPanel()
      await waitFor(() => expect(chrome.storage.session.set).toHaveBeenCalled())
      expect(
        within(panel.root).queryByTestId('sidepanel-retry-sentence')
      ).toBeNull()
      expect(
        within(panel.root).getByTestId('sidepanel-loading')
      ).toBeInTheDocument()
      log.mockRestore()
    })

    it('a panel mounted after the timeout shows the card as Retry (mount sweep)', async () => {
      seedSession({
        [HISTORY_KEY]: {
          ...emptyPanelHistory(),
          entries: [
            {
              ...failedSentenceHistory().entries[0],
              status: 'loading',
              errorMessage: '',
              token: 1,
              startedAt: Date.now() - PANEL_REQUEST_TIMEOUT_MS,
            },
          ],
        },
      })
      const panel = mountPanel()
      await within(panel.root).findByTestId('sidepanel-retry-sentence')
      expect(countOf('translateSentence')).toBe(0)
    })

    it('overlapping Retry clicks from two panels send exactly one request', async () => {
      seedSession({ [HISTORY_KEY]: failedSentenceHistory() })
      const panelA = mountPanel()
      const panelB = mountPanel()
      const retryA = await within(panelA.root).findByTestId(
        'sidepanel-retry-sentence'
      )
      const retryB = await within(panelB.root).findByTestId(
        'sidepanel-retry-sentence'
      )
      await act(async () => {
        fireEvent.click(retryA)
        fireEvent.click(retryB)
      })
      await waitFor(() => expect(countOf('translateSentence')).toBe(1))
      await act(async () => {
        await Promise.resolve()
      })
      expect(countOf('translateSentence')).toBe(1)
    })

    it('overlapping same-sentence events with an anchor word send one translation and one lookup', async () => {
      mockSendMessage.mockImplementation(() => new Promise(() => {}))
      const panelA = mountPanel()
      const panelB = mountPanel()
      await within(panelA.root).findByTestId('sidepanel-empty-state')
      act(() => {
        fireSentence('evt-x', 'great')
        fireSentence('evt-y', 'great')
      })
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      await act(async () => {
        await Promise.resolve()
      })
      expect(countOf('translateSentence')).toBe(1)
      expect(countOf('getOneWord')).toBe(1)
      expect(
        within(panelB.root).getAllByTestId('sidepanel-sentence')
      ).toHaveLength(1)
    })

    it('does not send context when its history write fails', async () => {
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message => {
        if (message.type === 'getOneWord') return dictionary.promise
        return { success: true, chinese: '译文' }
      })
      const panel = mountPanel()
      await within(panel.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      const log = jest.spyOn(console, 'error').mockImplementation(() => {})
      ;(chrome.storage.session.set as jest.Mock).mockRejectedValue(
        new Error('write failed')
      )
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(countOf('translateWordInContext')).toBe(0)
      log.mockRestore()
    })

    it('does not send context after the word card is removed while the dictionary waits', async () => {
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message =>
        message.type === 'getOneWord'
          ? dictionary.promise
          : { success: true, chinese: '译文' }
      )
      const panel = mountPanel()
      await within(panel.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      fireEvent.click(
        await within(panel.root).findByTestId('sidepanel-remove-great')
      )
      await waitFor(() =>
        expect(
          within(panel.root).queryByTestId('sidepanel-card-great')
        ).toBeNull()
      )
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
        await new Promise(resolve => setTimeout(resolve, 50))
      })
      expect(countOf('translateWordInContext')).toBe(0)
    })

    it('does not send context after the dictionary token times out', async () => {
      jest.useFakeTimers()
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message =>
        message.type === 'getOneWord'
          ? dictionary.promise
          : { success: true, chinese: '译文' }
      )
      const panel = mountPanel()
      await within(panel.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      await act(async () => {
        jest.advanceTimersByTime(PANEL_REQUEST_TIMEOUT_MS + 1)
      })
      await within(panel.root).findByTestId('sidepanel-retry-context-great')
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
        await jest.runAllTimersAsync()
      })
      expect(countOf('translateWordInContext')).toBe(0)
    })

    it('times out a dictionary chain after its owner closes without resending', async () => {
      jest.useFakeTimers()
      mockSendMessage.mockImplementation(async message =>
        message.type === 'getOneWord'
          ? new Promise(() => {})
          : { success: true, chinese: '译文' }
      )
      const owner = mountPanel()
      const other = mountPanel()
      await within(owner.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      act(() => owner.unmount())
      await act(async () => {
        jest.advanceTimersByTime(PANEL_REQUEST_TIMEOUT_MS + 1)
      })
      await within(other.root).findByTestId('sidepanel-retry-context-great')
      expect(countOf('getOneWord')).toBe(1)
      expect(countOf('translateWordInContext')).toBe(0)
    })

    it('times out an Undo-paused follow-up after its owner closes without resending', async () => {
      jest.useFakeTimers()
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message =>
        message.type === 'getOneWord'
          ? dictionary.promise
          : { success: true, chinese: '译文' }
      )
      const owner = mountPanel()
      const other = mountPanel()
      await within(owner.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      fireEvent.click(
        await within(other.root).findByTestId('sidepanel-clear-all')
      )
      await within(other.root).findByTestId('sidepanel-undo-clear')
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
      })
      expect(countOf('translateWordInContext')).toBe(0)
      act(() => owner.unmount())
      fireEvent.click(within(other.root).getByTestId('sidepanel-undo-clear'))
      await within(other.root).findByTestId('sidepanel-card-great')
      await act(async () => {
        jest.advanceTimersByTime(PANEL_REQUEST_TIMEOUT_MS + 1)
      })
      await within(other.root).findByTestId('sidepanel-retry-context-great')
      expect(countOf('getOneWord')).toBe(1)
      expect(countOf('translateWordInContext')).toBe(0)
    })

    it('dictionary-then-context continues for the sending panel while the other one is the one in view', async () => {
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message => {
        if (message.type === 'getOneWord') return dictionary.promise
        if (message.type === 'translateWordInContext') {
          return { success: true, chinese: '很棒的' }
        }
        return { success: true, chinese: '猫是很棒的宠物。' }
      })
      mountPanel()
      const panelB = mountPanel()
      await within(panelB.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
      })
      await waitFor(() => expect(countOf('translateWordInContext')).toBe(1))
      await waitFor(() =>
        expect(
          within(panelB.root).getByTestId('sidepanel-card-great')
        ).toHaveTextContent('很棒的')
      )
    })

    it('a follow-up paused by Clear in the other panel is sent after Undo there', async () => {
      const dictionary = deferred<unknown>()
      mockSendMessage.mockImplementation(async message => {
        if (message.type === 'getOneWord') return dictionary.promise
        if (message.type === 'translateWordInContext') {
          return { success: true, chinese: '很棒的' }
        }
        return { success: true, chinese: '猫是很棒的宠物。' }
      })
      mountPanel()
      const panelB = mountPanel()
      await within(panelB.root).findByTestId('sidepanel-empty-state')
      act(() => fireSentence(nextEventId(), 'great'))
      await waitFor(() => expect(countOf('getOneWord')).toBe(1))

      fireEvent.click(
        await within(panelB.root).findByTestId('sidepanel-clear-all')
      )
      await within(panelB.root).findByTestId('sidepanel-undo-clear')
      await act(async () => {
        dictionary.resolve({
          success: false,
          error: 'Dictionary lookup failed',
        })
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(countOf('translateWordInContext')).toBe(0)

      fireEvent.click(within(panelB.root).getByTestId('sidepanel-undo-clear'))
      await waitFor(() => expect(countOf('translateWordInContext')).toBe(1))
    })

    it('removing a card in one panel removes it from the other', async () => {
      seedSession({
        [HISTORY_KEY]: {
          ...emptyPanelHistory(),
          entries: [
            {
              ...failedSentenceHistory().entries[0],
              status: 'loaded',
              chinese: '猫是很棒的宠物。',
              errorMessage: '',
              words: [
                {
                  word: 'great',
                  key: 'great',
                  dictionaryStatus: 'loaded',
                  dictionaryChinese: 'adj. 很棒的',
                  contextStatus: 'loaded',
                  contextChinese: '很棒的',
                },
              ],
            },
          ],
        },
      })
      const panelA = mountPanel()
      const panelB = mountPanel()
      await within(panelB.root).findByTestId('sidepanel-card-great')
      await within(panelA.root).findByTestId('sidepanel-card-great')
      fireEvent.click(within(panelA.root).getByTestId('sidepanel-remove-great'))
      await waitFor(() => {
        expect(
          within(panelB.root).queryByTestId('sidepanel-card-great')
        ).toBeNull()
      })
    })
  })

  it('Undo window ends at expiresAt for a late-mounted panel', async () => {
    jest.useFakeTimers()
    const now = Date.now()
    jest.setSystemTime(now)
    const history: StoredPanelHistory = {
      ...emptyPanelHistory(),
      cleared: {
        generation: 1,
        entries: [loadedSentence('Cleared', 0)],
        expiresAt: now + 5000,
      },
      clearGeneration: 1,
    }
    seedSession({ [HISTORY_KEY]: history })

    jest.setSystemTime(now + 3000)
    const panel = mountPanel()
    await waitFor(() =>
      expect(
        within(panel.root).getByTestId('sidepanel-undo-clear')
      ).toBeInTheDocument()
    )

    act(() => {
      jest.advanceTimersByTime(2001)
    })

    await waitFor(() =>
      expect(
        within(panel.root).queryByTestId('sidepanel-undo-clear')
      ).not.toBeInTheDocument()
    )
    jest.useRealTimers()
  })

  it('duplicate eventId is skipped; two distinct events both process', async () => {
    const panelA = mountPanel()
    const panelB = mountPanel()
    await within(panelA.root).findByTestId('sidepanel-empty-state')

    const sharedCreatedAt = Date.now()
    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: 'Cats are great pets.',
              word: '',
              createdAt: sharedCreatedAt,
              eventId: 'same-evt',
            },
          },
        },
        'session'
      )
    })
    await within(panelA.root).findByTestId('sidepanel-chinese')

    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: 'Cats are great pets.',
              word: '',
              createdAt: sharedCreatedAt,
              eventId: 'same-evt',
            },
          },
        },
        'session'
      )
    })

    act(() => {
      fireStorageChange(
        {
          [PENDING_SENTENCE_STORAGE_KEY]: {
            newValue: {
              sentence: 'Dogs are great pets.',
              word: '',
              createdAt: sharedCreatedAt,
              eventId: 'other-evt',
            },
          },
        },
        'session'
      )
    })

    await waitFor(() => {
      expect(
        within(panelA.root).getAllByTestId('sidepanel-sentence')
      ).toHaveLength(2)
      expect(
        within(panelB.root).getAllByTestId('sidepanel-sentence')
      ).toHaveLength(2)
    })

    const translateCalls = mockSendMessage.mock.calls.filter(
      ([message]) => message?.type === 'translateSentence'
    )
    expect(translateCalls).toHaveLength(2)
  })
})
