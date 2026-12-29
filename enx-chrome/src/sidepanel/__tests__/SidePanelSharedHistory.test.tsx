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
import type { ReadingSnapshot } from '@/lib/messageContract'

// The current-language switch has its own test and sends its own messages.
jest.mock('../CurrentExplanationLanguage', () => () => null)
jest.mock('@/hooks/usePanelExplanationLanguage', () => jest.requireActual('@/test/fakePanelExplanationLanguage'))

const PANEL_TAB_ID = 7
const PENDING_SENTENCE_STORAGE_KEY = pendingSentenceKey(PANEL_TAB_ID)
const HISTORY_KEY = panelHistoryKey(PANEL_TAB_ID)

const mockSendMessage = sendMessageToBackground as jest.Mock
const readingSnapshot = (sentence: string): ReadingSnapshot => {
  const { bookKey, anchor, owner, documentId } = sentenceSource(sentence)
  return { bookKey, owner: owner!, documentId: documentId!, sourceUrl: anchor.sourceUrl,
    position: anchor, pins: [{ id: 'persisted', anchor }] }
}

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
    'gates reading snapshot and section visibility for pins=%s, positions=%s',
    async (pinsOn, positionsOn) => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = String(pinsOn)
      process.env.VITE_READING_POSITIONS_ENABLED = String(positionsOn)
      const old = deferred<ReadingSnapshot>()
      const current = readingSnapshot('Book B position.')
      current.pins.push({
        id: 'off-page',
        anchor: {
          ...current.pins[0].anchor,
          sentence: 'A pin from the next chapter.',
          sourceUrl: 'https://example.com/book/next',
        },
      })
      if (pinsOn || positionsOn) {
        jest
          .mocked(chrome.runtime.sendMessage)
          .mockReturnValueOnce(old.promise)
          .mockResolvedValueOnce(current)
      }
      try {
        const { root } = mountPanel()
        const panel = within(root)
        if (!pinsOn && !positionsOn) {
          await panel.findByTestId('sidepanel-empty-state')
          expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({
            type: 'getReadingSnapshot',
          })
          expect(panel.queryByRole('heading', { name: 'Reading position' })).toBeNull()
          expect(panel.queryByRole('heading', { name: 'Pinned sentences' })).toBeNull()
          return
        }
        const [updated] = jest.mocked(chrome.tabs.onUpdated.addListener).mock.calls[0]
        act(() => updated(PANEL_TAB_ID, { url: 'https://example.com/b' }, { id: PANEL_TAB_ID }))
        const expectedHeading = positionsOn ? 'Reading position' : 'Pinned sentences'
        expect(await panel.findByRole('heading', { name: expectedHeading })).toBeVisible()
        if (positionsOn) {
          expect(panel.getByRole('heading', { name: 'Reading position' })).toBeVisible()
        } else {
          expect(panel.queryByRole('heading', { name: 'Reading position' })).toBeNull()
        }
        if (pinsOn) {
          expect(panel.getByRole('heading', { name: 'Pinned sentences' })).toBeVisible()
        } else {
          expect(panel.queryByRole('heading', { name: 'Pinned sentences' })).toBeNull()
        }
        expect(panel.queryAllByText('Book B position.')).toHaveLength(
          (positionsOn ? 1 : 0) + (pinsOn ? 1 : 0)
        )
        expect(panel.queryAllByRole('button', { name: 'Unpin' })).toHaveLength(pinsOn ? 2 : 0)
        expect(panel.queryAllByRole('button', { name: 'Jump to pin' })).toHaveLength(pinsOn ? 1 : 0)
        expect(
          panel.queryAllByRole('button', { name: 'Jump to reading position' })
        ).toHaveLength(positionsOn ? 1 : 0)
        await act(async () => old.resolve(readingSnapshot('Book A position.')))
        expect(panel.queryByText('Book A position.')).toBeNull()
      } finally {
        delete process.env.VITE_PINNED_SENTENCES_ENABLED
        delete process.env.VITE_READING_POSITIONS_ENABLED
      }
    }
  )

  it('can pin again only after the exact saved pin is removed from the list', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    const saved = readingSnapshot(locateSentence)
    const key = 'readingPositions:user-a'
    const books = (pins: ReadingSnapshot['pins']) => ({
      books: { [saved.bookKey]: { position: saved.position, pins } },
    })
    try {
      const bookB = { ...readingSnapshot('Book B is open.'), bookKey: 'https://example.com/b', pins: [] }
      jest.mocked(chrome.runtime.sendMessage).mockResolvedValue(bookB)
      const { root } = await mountLoadedSentence()
      const panel = within(root)
      mockSendMessage.mockResolvedValueOnce({ ok: true, pinId: 'persisted' })
      fireEvent.click(panel.getByRole('button', { name: 'Pin', exact: true }))
      const pinned = await panel.findByRole('button', { name: 'Pinned' })
      expect(panel.getByText('Book B is open.')).toBeVisible()
      expect(mockSendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'pinSentence', source: expect.objectContaining({ bookKey: saved.bookKey }),
      }))
      jest.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ...saved, pins: [] })
      act(() => fireStorageChange({ [key]: { newValue: books(saved.pins) } }, 'local'))
      const unpin = await panel.findByRole('button', { name: 'Unpin' })
      fireEvent.click(unpin)
      expect(await panel.findByText('Could not unpin the sentence. Try again.')).toBeVisible()
      expect(pinned).toBeDisabled()
      fireEvent.click(unpin)
      expect(chrome.runtime.sendMessage).toHaveBeenLastCalledWith({
        type: 'unpinSentence', owner: saved.owner, bookKey: saved.bookKey, pinId: 'persisted',
      })
      act(() => fireStorageChange({ [key]: { oldValue: books(saved.pins), newValue: books([]) } }, 'local'))
      const pinAgain = await panel.findByRole('button', { name: 'Pin', exact: true })
      mockSendMessage.mockResolvedValueOnce({ ok: true, pinId: 'new-pin' })
      fireEvent.click(pinAgain)
      expect(await panel.findByRole('button', { name: 'Pinned' })).toBeDisabled()
      expect(panel.queryByRole('button', { name: 'Unpin' })).toBeNull()

      fireEvent.click(panel.getByRole('button', { name: 'Clear' }))
      await waitFor(() => expect(panel.queryByRole('button', { name: 'Pinned' })).toBeNull())
      const newPins = saved.pins.map(pin => ({ ...pin, id: 'new-pin' }))
      jest.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce({ ...saved, pins: newPins })
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ...saved, pins: [] })
      act(() => fireStorageChange({ [key]: { newValue: books(newPins) } }, 'local'))
      fireEvent.click(await panel.findByRole('button', { name: 'Unpin' }))
      expect(chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ pinId: 'new-pin' }))
      act(() => fireStorageChange({ [key]: { oldValue: books(newPins), newValue: books([]) } }, 'local'))
      await waitFor(() => expect(panel.queryByRole('button', { name: 'Unpin' })).toBeNull())
    } finally {
      delete process.env.VITE_PINNED_SENTENCES_ENABLED
      delete process.env.VITE_READING_POSITIONS_ENABLED
    }
  })

  it('refreshes on late recognition and clears the previous account until sign-in is confirmed', async () => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    const old = deferred<ReadingSnapshot>()
    const restored = readingSnapshot('Restored position.')
    jest.mocked(chrome.runtime.sendMessage)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(readingSnapshot('Recognised position.'))
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(restored)
    try {
      const { root } = mountPanel()
      const panel = within(root)
      await panel.findByTestId('sidepanel-empty-state')
      const notify = (message: unknown, sender = {}) => act(() => {
        for (const [listener] of jest.mocked(chrome.runtime.onMessage.addListener).mock.calls) {
          listener(message, sender, jest.fn())
        }
      })
      notify({ type: 'readingDocumentChanged' }, { tab: { id: PANEL_TAB_ID }, frameId: 0 })
      expect(await panel.findByText('Recognised position.')).toBeVisible()
      const confirm = (newValue: string | null) => act(() =>
        fireStorageChange({ 'enx-account-session-owner': { newValue } }, 'session'))
      notify({ action: 'accountInvalidated', cause: 'switched' })
      expect(panel.queryByText('Recognised position.')).toBeNull()
      confirm('user-b')
      notify({ action: 'accountInvalidated', cause: 'signed-out' })
      confirm(null)
      await act(async () => old.resolve(readingSnapshot('Signed-out reply.')))
      expect(panel.queryByRole('heading', { name: 'Reading position' })).toBeNull()
      confirm('user-a')
      expect(await panel.findByText('Restored position.')).toBeVisible()
    } finally {
      delete process.env.VITE_READING_POSITIONS_ENABLED
    }
  })

  it.each([
    [{ ok: true, pinId: 'saved' }, 'Pinned'],
    [
      { ok: false, code: 'pin-limit' },
      'Unpin a sentence from this book, then try again.',
    ],
    [
      { ok: false, code: 'storage-full' },
      'Free extension storage, then try again.',
    ],
    [
      { ok: false, code: 'write-failed' },
      'Could not pin the sentence. Try again.',
    ],
  ])(
    'uses the captured source and displays the pin reply %j',
    async (reply, feedback) => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
      try {
        const { root } = await mountLoadedSentence()
        mockSendMessage.mockResolvedValueOnce(reply)
        const actionTime = Date.now()
        fireEvent.click(
          within(root).getByRole('button', { name: 'Pin', exact: true })
        )
        expect(mockSendMessage).toHaveBeenCalledWith({
          type: 'pinSentence',
          source: sentenceSource(locateSentence),
          sentence: locateSentence,
          occurredAt: expect.any(Number),
        })
        const request = mockSendMessage.mock.lastCall?.[0]
        expect(request.occurredAt).toBeGreaterThanOrEqual(actionTime)
        expect(await within(root).findByText(feedback)).toBeVisible()
      } finally {
        delete process.env.VITE_PINNED_SENTENCES_ENABLED
      }
    }
  )

  it.each(['signed-out', 'unavailable'])(
    'retries pinning the captured sentence after the %s reply',
    async code => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
      try {
        const { root } = await mountLoadedSentence()
        const card = within(root)
        const pin = card.getByRole('button', { name: 'Pin', exact: true })
        const message = 'Pinning is unavailable for this sentence.'

        mockSendMessage.mockResolvedValueOnce({ ok: false, code })
        fireEvent.click(pin)
        expect(await card.findByText(message)).toBeVisible()
        expect(pin).toBeEnabled()

        mockSendMessage.mockResolvedValueOnce({ ok: true, pinId: 'saved' })
        fireEvent.click(pin)
        expect(card.queryByText(message)).toBeNull()
        expect(
          mockSendMessage.mock.calls.filter(
            ([request]) => request?.type === 'pinSentence'
          )
        ).toHaveLength(2)
        expect(mockSendMessage).toHaveBeenLastCalledWith({
          type: 'pinSentence',
          source: sentenceSource(locateSentence),
          sentence: locateSentence,
          occurredAt: expect.any(Number),
        })
        expect(await card.findByRole('button', { name: 'Pinned' })).toBeDisabled()
      } finally {
        delete process.env.VITE_PINNED_SENTENCES_ENABLED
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

  it('hides pin and position controls, skips snapshot, shows history and keeps Locate with both flags off', async () => {
    const { root } = await mountLoadedSentence()
    const panel = within(root)
    expect(panel.getByText(locateSentence)).toBeVisible()
    expect(panel.queryByRole('button', { name: 'Pin', exact: true })).toBeNull()
    expect(
      panel.queryByText('Pinning is unavailable for this sentence.')
    ).toBeNull()
    expect(panel.queryByRole('heading', { name: 'Reading position' })).toBeNull()
    expect(panel.queryByRole('heading', { name: 'Pinned sentences' })).toBeNull()
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({
      type: 'getReadingSnapshot',
    })
    mockSendMessage.mockResolvedValueOnce({ success: true })
    await clickLocate(root)
    expect(mockSendMessage).toHaveBeenLastCalledWith({
      type: 'locateSentence',
      sentence: locateSentence,
      source: sentenceSource(locateSentence),
    })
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
        entries: [
          {
            kind: 'word',
            word: 'cats',
            key: 'cats',
            dictionaryStatus: 'loaded',
            contextStatus: 'none',
            dictionaryChinese: '猫',
          },
        ],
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
