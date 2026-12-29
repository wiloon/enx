// Reading positions (ADR-081, ADR-082, ADR-083; #897): the background's one
// writer, driven through the real message handler on a fake
// chrome.storage.local. Clerk decides whose position a message records.
// jscpd:ignore-start (each test file mocks the config it needs; a jest.mock factory cannot be shared)
jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: 'http://localhost:3000',
    auth: {
      provider: 'clerk' as const,
      publishableKey: 'pk_test_x',
      syncHost: 'https://clerk.localhost.test',
    },
    uiOrigins: ['http://localhost:3000'],
    environment: 'test',
  },
}))
jest.mock('@/lib/auth/selectWorkerAuth', () =>
  jest.requireActual('@/test/fakeWorkerAuth')
)

import { createClient, emitSessionChange, fakeSession } from '@/test/fakeWorkerAuth'
// jscpd:ignore-end (the mocked config block ends here)
import { deferred } from '@/test/deferred'
import * as workerLog from '../swlog'
import {
  __resetClerkClientCacheForTests,
  __restartReadingPositionWriterForTests,
  captureReadingPositionContext,
  readingPositionApi,
} from '../background'

const onMessage = (chrome.runtime.onMessage.addListener as jest.Mock).mock
  .calls[0][0] as (
  request: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => boolean
const [closeTab] = (chrome.tabs.onRemoved.addListener as jest.Mock).mock.calls[0]
const [updateTab] = (chrome.tabs.onUpdated.addListener as jest.Mock).mock.calls[0]

const BOOK = 'https://standardebooks.org/ebooks/a/b/text/single-page'
const OTHER_BOOK = 'https://example.com/another-book'
const CHAPTER_BOOK = 'https://standardebooks.org/ebooks/a/b/text'
const CHAPTER_2 = `${CHAPTER_BOOK}/chapter-2`
const CHAPTER_5 = `${CHAPTER_BOOK}/chapter-5`
const KEY_A = 'readingPositions:user-a'
const KEY_B = 'readingPositions:user-b'

let signedInAs: string | null
let local: Record<string, unknown>
let session: Record<string, unknown>
let failingSets: number
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const bytesOf = (key: string) =>
  new TextEncoder().encode(key + JSON.stringify(local[key])).length

const anchor = (sentence: string, occurredAt: number, sourceUrl = BOOK) => ({
  sentence,
  before: 'the words before it',
  after: 'the words after it',
  offset: 4200,
  articleLength: 90000,
  sourceUrl,
  title: 'A Book',
  occurredAt,
})

describe('worker reading-position API', () => {
  const bookKey = 'https://example.com/read?q=a+b%26c'
  const position = anchor('Private sentence.', 100, 'https://example.com/private-source')
  const route = 'http://localhost:8090/api/reading-positions'
  const context = () => captureReadingPositionContext('user-a')
  const reply = (status: number, body: unknown) => ({
    ok: status === 200,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })

  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    global.fetch = jest.fn()
  })

  it('lists validated positions through a passive authenticated GET', async () => {
    const positions = [{ bookKey, anchor: position }]
    jest.mocked(fetch).mockResolvedValueOnce(reply(200, { positions }) as Response)

    expect(await readingPositionApi.list(context())).toEqual({
      ok: true,
      positions,
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      route,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer jwt' }),
      })
    )
  })

  it('resumes with exactly one encoded book key and returns the validated position', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(reply(200, { position }) as Response)

    expect(await readingPositionApi.resume(context(), bookKey)).toEqual({
      ok: true,
      position,
    })
    expect(fetch).toHaveBeenCalledWith(
      `${route}?bookKey=https%3A%2F%2Fexample.com%2Fread%3Fq%3Da%2Bb%2526c`,
      expect.objectContaining({ method: 'GET' })
    )
  })

  it('puts the validated anchor and returns the newer stored position', async () => {
    const newer = { ...position, occurredAt: 200 }
    jest.mocked(fetch).mockResolvedValueOnce(reply(200, { position: newer }) as Response)

    expect(await readingPositionApi.put(context(), bookKey, position)).toEqual({
      ok: true,
      position: newer,
    })
    expect(fetch).toHaveBeenCalledWith(
      route,
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ bookKey, anchor: position }),
      })
    )
  })

  it.each([
    ['explicit absence', 200, { position: null }, { ok: true, position: null }],
    ['missing position', 200, {}, { ok: false, code: 'malformed' }],
    ['invalid anchor', 200, { position: { ...position, offset: -1 } }, { ok: false, code: 'malformed' }],
    ['older API', 404, {}, { ok: false, code: 'unsupported' }],
    ['ambiguous server response', 503, {}, { ok: false, code: 'failed' }],
  ])('handles %s on resume without replay', async (_, status, body, expected) => {
    jest.mocked(fetch).mockResolvedValue(reply(status, body) as Response)
    const pending = readingPositionApi.resume(context(), bookKey)
    await jest.advanceTimersByTimeAsync(3000)
    expect(await pending).toEqual(expected)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports malformed JSON on a successful response', async () => {
    const response = reply(200, undefined)
    jest.mocked(fetch).mockResolvedValueOnce({
      ...response,
      json: async () => {
        throw new SyntaxError('invalid JSON')
      },
    } as Response)
    expect(await readingPositionApi.resume(context(), bookKey)).toEqual({
      ok: false,
      code: 'malformed',
    })
  })

  it('reports an ambiguous network failure on resume without replay', async () => {
    jest.mocked(fetch).mockRejectedValue(new TypeError('NetworkError when attempting to fetch resource'))
    const pending = readingPositionApi.resume(context(), bookKey)
    await jest.advanceTimersByTimeAsync(3000)
    expect(await pending).toEqual({ ok: false, code: 'network' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('stops retries on the API feature-disabled response even for the passive list', async () => {
    jest.mocked(fetch).mockResolvedValue(reply(503, { code: 'feature_disabled' }) as Response)
    const pending = readingPositionApi.list(context())
    await jest.advanceTimersByTimeAsync(3000)
    expect(await pending).toEqual({ ok: false, code: 'feature_disabled' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('denies all operations before dispatch when the local flag is off', async () => {
    delete process.env.VITE_READING_POSITIONS_ENABLED
    const owned = context()
    const disabled = { ok: false, code: 'disabled' }
    expect(await readingPositionApi.list(owned)).toEqual(disabled)
    expect(await readingPositionApi.resume(owned, bookKey)).toEqual(disabled)
    expect(await readingPositionApi.put(owned, bookKey, position)).toEqual(disabled)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects A-owned work invoked after B signs in', async () => {
    const owned = context()
    signedInAs = 'user-b'
    await emitSessionChange()
    expect(await readingPositionApi.put(owned, bookKey, position)).toEqual({
      ok: false,
      code: 'session-changed',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops 401 replay when the account switches during the forced mint', async () => {
    const mint = deferred<string>()
    const refreshing = deferred<void>()
    createClient.mockResolvedValueOnce(
      fakeSession('user-a', async options => {
        if (!options?.forceRefresh) return 'jwt'
        refreshing.resolve()
        return mint.promise
      })
    )
    jest.mocked(fetch).mockResolvedValueOnce(reply(401, {}) as Response)
    const pending = readingPositionApi.resume(context(), bookKey)
    await refreshing.promise
    signedInAs = 'user-b'
    await emitSessionChange()
    mint.resolve('fresh-jwt')
    expect(await pending).toEqual({ ok: false, code: 'session-changed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('checks the flag again before a deferred list retry', async () => {
    jest.mocked(fetch).mockResolvedValueOnce(reply(503, {}) as Response)
    const pending = readingPositionApi.list(context())
    await jest.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    delete process.env.VITE_READING_POSITIONS_ENABLED
    expect(await settle(pending)).toEqual({ ok: false, code: 'disabled' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('never mints or fetches for a context whose claimed account differs from the authenticated account', async () => {
    const mint = jest.fn().mockResolvedValue('user-b-jwt')
    createClient.mockResolvedValueOnce(fakeSession('user-b', mint))
    expect(await readingPositionApi.resume(context(), bookKey)).toEqual({
      ok: false,
      code: 'session-changed',
    })
    expect(mint).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['sign-out', 'flag-off'])('drops a late successful reply after %s', async cause => {
    const responding = deferred<Response>()
    const dispatched = deferred<void>()
    jest.mocked(fetch).mockImplementationOnce(() => {
      dispatched.resolve()
      return responding.promise
    })
    const pending = readingPositionApi.resume(context(), bookKey)
    await dispatched.promise
    if (cause === 'sign-out') await send({ type: 'accountSignedOut' })
    else delete process.env.VITE_READING_POSITIONS_ENABLED
    responding.resolve(reply(200, { position }) as Response)
    expect(await pending).toEqual({
      ok: false,
      code: cause === 'sign-out' ? 'session-changed' : 'disabled',
    })
  })

  it('keeps reading and provider data out of worker and console diagnostics', async () => {
    const log = jest.spyOn(workerLog, 'swlog')
    const secrets = [
      'token-A-suffix01',
      'token-B-suffix02',
      'unauthorized body',
      'mint error',
      'recheck error',
      'network error',
    ]
    const [token, fresh, body, mintError, recheckError, networkError] = secrets
    const mint = jest
      .fn()
      .mockResolvedValueOnce(token)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(token)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(token)
      .mockRejectedValue(new Error(mintError))
    createClient
      .mockResolvedValueOnce(fakeSession('user-a', mint))
      .mockRejectedValueOnce(new Error(recheckError))
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(reply(401, body) as Response)
      .mockResolvedValueOnce(reply(200, { position }) as Response)
      .mockResolvedValueOnce(reply(401, body) as Response)
      .mockResolvedValueOnce(reply(401, body) as Response)
      .mockRejectedValueOnce(new TypeError(`Failed to fetch: ${networkError}`))
    const owned = context()
    try {
      expect(await readingPositionApi.resume(owned, bookKey)).toEqual({
        ok: true,
        position,
      })
      expect(await readingPositionApi.resume(owned, bookKey)).toEqual({
        ok: false,
        code: 'failed',
      })
      expect(await readingPositionApi.resume(owned, bookKey)).toEqual({
        ok: false,
        code: 'network',
      })
      expect(await settle(readingPositionApi.resume(owned, bookKey))).toMatchObject({ ok: false })
      expect(mint).toHaveBeenNthCalledWith(2, { forceRefresh: true })
      expect(fetch).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: `Bearer ${fresh}`,
          }),
        })
      )
      expect(log).toHaveBeenCalled()
      const entries = [log, console.log, console.warn, console.error]
        .flatMap(spy => jest.mocked(spy).mock.calls.flat())
      const diagnostics = JSON.stringify(entries, (_, value) =>
        value instanceof Error ? value.message : value
      )
      for (const secret of [...secrets, token.slice(-8), fresh.slice(-8), 'example.com', position.sentence]) {
        expect(diagnostics).not.toContain(secret)
      }
    } finally {
      log.mockRestore()
    }
  })
})

const send = (request: unknown, tabId = 1, sender: chrome.runtime.MessageSender = {}) =>
  new Promise<Record<string, unknown>>(resolve => {
    onMessage(request, { tab: { id: tabId }, ...sender }, resolve as (r: unknown) => void)
  })
const record = (bookKey: string, a: ReturnType<typeof anchor>, tabId = 1) =>
  send({ type: 'recordReadingPosition', bookKey, anchor: a }, tabId)
const open = (bookKey: string) => send({ type: 'openReadingPosition', bookKey })
const panelSender = {
  url: 'chrome-extension://test/sidepanel.html?tabId=1',
  tab: undefined,
}
const capturedSource = (a = anchor('The captured sentence.', 100)) => ({
  bookKey: BOOK,
  anchor: a,
  owner: 'user-a',
  tabId: 1,
  frameId: 0,
  documentId: 'old-document',
})
const pin = (source = capturedSource(), sender = panelSender) =>
  send(
    {
      type: 'pinSentence',
      source,
      sentence: source.anchor.sentence,
      occurredAt: 300,
    },
    1,
    sender
  )
const unpin = (pinId: unknown, bookKey = BOOK) =>
  send(
    { type: 'unpinSentence', owner: 'user-a', bookKey, pinId },
    1,
    panelSender
  )
const settle = async <T>(pending: Promise<T>) => {
  await jest.advanceTimersByTimeAsync(2000)
  return pending
}

type Books = Record<
  string,
  {
    position?: { sentence: string }
    pins?: { id: string; anchor: { sentence: string } }[]
    touchedAt: number
  }
>
const storedBooks = (key = KEY_A) =>
  (local[key] as { books: Books } | undefined)?.books
const storedSentence = (bookKey = BOOK, key = KEY_A) =>
  storedBooks(key)?.[bookKey]?.position?.sentence

afterEach(() => {
  delete process.env.VITE_PINNED_SENTENCES_ENABLED
  delete process.env.VITE_READING_POSITIONS_ENABLED
})

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  __resetClerkClientCacheForTests()
  __restartReadingPositionWriterForTests()
  signedInAs = 'user-a'
  local = {}
  failingSets = 0
  createClient.mockImplementation(async () => ({
    hasSession: () => Boolean(signedInAs),
    subject: () => signedInAs,
    getToken: async () => (signedInAs ? 'jwt' : null),
    classifySession: async () => (signedInAs ? 'present' : 'unconfirmed'),
  }))
  session = {}
  ;(chrome.storage.session.get as jest.Mock).mockImplementation(
    async (key: string) => ({ [key]: session[key] })
  )
  ;(chrome.storage.session.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => Object.assign(session, items)
  )
  Object.assign(chrome.storage.session, {
    getKeys: jest.fn(async () => Object.keys(session)),
    remove: jest.fn(async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete session[key]
    }),
  })
  ;(chrome.storage.local.get as jest.Mock).mockImplementation(
    async (key: string) => (key in local ? { [key]: clone(local[key]) } : {})
  )
  ;(chrome.storage.local.set as jest.Mock).mockImplementation(
    async (items: Record<string, unknown>) => {
      if (failingSets > 0) {
        failingSets--
        throw new Error('QUOTA_BYTES quota exceeded')
      }
      Object.assign(local, clone(items))
    }
  )
  Object.assign(chrome.storage.local, {
    getKeys: jest.fn(async () => Object.keys(local)),
    getBytesInUse: jest.fn(async (keys: string[] | null) =>
      (keys ?? Object.keys(local))
        .filter(key => key in local)
        .reduce((total, key) => total + bytesOf(key), 0)
    ),
  })
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([])
  ;(chrome.runtime.sendMessage as jest.Mock).mockResolvedValue(undefined)
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})

describe('pinned sentences', () => {
  beforeEach(() => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 1, windowId: 2, active: false, splitViewId: 3, url: OTHER_BOOK },
      { id: 2, windowId: 2, active: true, splitViewId: 3 },
    ])
  })

  it('reads the live document book without changing recency or filling in missing pins', async () => {
    const position = anchor('Chapter edition.', 200, CHAPTER_2)
    await settle(record(CHAPTER_BOOK, position))
    await jest.advanceTimersByTimeAsync(1)
    const stored = clone(local)
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { frameId: 0, documentId: 'current-document' },
    ])
    jest.mocked(chrome.tabs.sendMessage).mockResolvedValue({
      bookKey: CHAPTER_BOOK,
      sourceUrl: CHAPTER_5,
    })
    expect(await send({ type: 'getReadingSnapshot' }, 1, panelSender)).toEqual({
      owner: 'user-a',
      documentId: 'current-document',
      bookKey: CHAPTER_BOOK,
      sourceUrl: CHAPTER_5,
      position,
      pins: [],
    })
    expect(local).toEqual(stored)
  })

  it('reveals only the persisted pin in the current account and document', async () => {
    const saved = await pin()
    await settle(record(BOOK, anchor('Later position.', 500)))
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { frameId: 0, documentId: 'current-document' },
    ])
    const relay = jest.mocked(chrome.tabs.sendMessage)
    relay.mockImplementation(async (_tab, message) => message.action === 'getReadingDocument'
      ? { bookKey: BOOK, sourceUrl: BOOK }
      : { success: true })
    const jump = { type: 'jumpToReadingAnchor', bookKey: BOOK, owner: 'user-a',
      documentId: 'current-document', pinId: saved.pinId }
    for (const stale of [{ owner: 'user-b' }, { documentId: 'previous' }, { pinId: 'missing' }]) {
      expect(await send({ ...jump, ...stale }, 1, panelSender)).toEqual({ success: false })
    }
    expect(relay.mock.calls.some(([, message]) => message.action === 'revealReadingAnchor')).toBe(false)
    expect(await send(jump, 1, panelSender)).toEqual({ success: true })
    expect(relay).toHaveBeenLastCalledWith(1, {
      action: 'revealReadingAnchor', bookKey: BOOK, owner: 'user-a',
      anchor: { ...capturedSource().anchor, occurredAt: 300 },
    }, { documentId: 'current-document' })
  })

  it('pins the captured book from a split view after navigation and ignores a delayed lookup', async () => {
    await settle(record(BOOK, anchor('Intervening lookup.', 200)))
    await settle(record(OTHER_BOOK, anchor('Book B.', 250, OTHER_BOOK)))
    const source = capturedSource()
    const expected = { ...source.anchor, occurredAt: 300 }
    const delayed = record(BOOK, anchor('Delayed lookup.', 299))
    expect(await pin(source)).toEqual({ ok: true, pinId: expect.any(String) })
    expect(await settle(delayed)).toEqual({ ok: true })
    expect(storedBooks()?.[BOOK]).toMatchObject({
      position: expected,
      pins: [{ id: expect.any(String), anchor: expected }],
    })
    expect(storedSentence(OTHER_BOOK)).toBe('Book B.')
  })

  it('serializes concurrent pins and removes exactly the requested pin without moving the position', async () => {
    const [first, second] = await Promise.all([pin(), pin()])
    expect(first).toMatchObject({ ok: true, pinId: expect.any(String) })
    expect(second).toMatchObject({ ok: true, pinId: expect.any(String) })
    expect(first.pinId).not.toBe(second.pinId)
    const position = storedBooks()?.[BOOK].position
    expect(await unpin(first.pinId, OTHER_BOOK)).toEqual({
      ok: false,
      code: 'unavailable',
    })
    expect(await unpin(first.pinId)).toEqual({ ok: true })
    expect(storedBooks()?.[BOOK]).toMatchObject({
      position,
      pins: [{ id: second.pinId }],
    })
  })

  it.each(['pin', 'unpin'])(
    'rejects a queued %s after an account switch',
    async action => {
      const initial = await pin()
      expect(initial).toMatchObject({ ok: true })
      const before = clone(local)
      const wait = deferred<void>()
      const started = deferred<void>()
      const bytesInUse = chrome.storage.local.getBytesInUse as jest.Mock
      const measure = bytesInUse.getMockImplementation()!
      bytesInUse.mockImplementationOnce(async keys => {
        started.resolve()
        await wait.promise
        return measure(keys)
      })
      const mutation = action === 'pin' ? pin() : unpin(initial.pinId)
      await started.promise
      signedInAs = 'user-b'
      wait.resolve()
      expect(await mutation).toEqual({ ok: false, code: 'signed-out' })
      expect(local).toEqual(before)
    }
  )

  it('refuses both mutations before local storage access when the flag is off', async () => {
    const { pinId } = await pin()
    process.env.VITE_PINNED_SENTENCES_ENABLED = '1'
    jest.clearAllMocks()
    expect(await pin()).toEqual({ ok: false, code: 'disabled' })
    expect(await unpin(pinId)).toEqual({ ok: false, code: 'disabled' })
    expect(chrome.storage.local.get).not.toHaveBeenCalled()
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
  })

  it.each([
    [
      'wrong panel URL',
      capturedSource(),
      { ...panelSender, url: `https://example.com/sidepanel.html?tabId=1` },
      'unavailable',
    ],
    [
      'wrong owner tab',
      { ...capturedSource(), tabId: 2 },
      panelSender,
      'unavailable',
    ],
    [
      'previous account',
      { ...capturedSource(), owner: 'user-b' },
      panelSender,
      'signed-out',
    ],
    [
      'incomplete source',
      { ...capturedSource(), documentId: '' },
      panelSender,
      'unavailable',
    ],
    [
      'over 1 KB',
      capturedSource(anchor('é'.repeat(513), 100)),
      panelSender,
      'unavailable',
    ],
  ] as const)(
    'refuses pinning with %s without writing',
    async (_case, source, sender, code) => {
      expect(await pin(source, sender)).toEqual({ ok: false, code })
      expect(storedBooks()).toBeUndefined()
      expect(storedBooks(KEY_B)).toBeUndefined()
    }
  )

  it('keeps the position and all 100 pins when at capacity', async () => {
    const position = anchor('Book A position.', 200)
    local[KEY_A] = {
      books: {
        [BOOK]: {
          position,
          touchedAt: 1,
          pins: Array.from({ length: 99 }, (_, id) => ({
            id: String(id),
            anchor: position,
          })),
        },
      },
    }
    expect(await pin()).toMatchObject({ ok: true })
    const before = clone(local[KEY_A])
    expect(await pin(capturedSource(anchor('Another sentence.', 200)))).toEqual(
      { ok: false, code: 'pin-limit' }
    )
    expect(local[KEY_A]).toEqual(before)
  })

  it.each(['feature budget', 'shared quota', 'storage write'])(
    'preserves pins and position after a pin fails on %s',
    async failure => {
      expect(await pin()).toMatchObject({ ok: true })
      const before = clone(local[KEY_A])
      if (failure === 'feature budget') local[KEY_B] = 'x'.repeat(4_193_800)
      if (failure === 'shared quota') local.enxSwLog = 'x'.repeat(10_485_250)
      if (failure === 'storage write') failingSets = 1
      expect(
        await pin(capturedSource(anchor('Another sentence.', 200)))
      ).toEqual({
        ok: false,
        code: failure === 'storage write' ? 'write-failed' : 'storage-full',
      })
      expect(local[KEY_A]).toEqual(before)
    }
  )
})

describe('chapter reading position handoff', () => {
  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  })
  const position = anchor('A sentence in chapter five.', 200, CHAPTER_5)
  const origin = { url: `${CHAPTER_2}?utm_source=feed#start`, documentId: 'origin', frameId: 0 }
  const arrival = { url: CHAPTER_5, documentId: 'arrival', frameId: 0 }
  const ready = (sender = origin, tab = 1, bookKey = CHAPTER_BOOK) =>
    send({ type: 'openReadingPosition', bookKey }, tab, sender)
  const begin = (offer: unknown, sender = origin, tab = 1) =>
    send({ type: 'resumeReadingPosition', offer }, tab, sender)

  const display = async () => {
    await settle(record(CHAPTER_BOOK, position))
    const shown = await ready()
    expect(shown).toMatchObject({ position, offer: expect.any(String) })
    return shown.offer
  }

  it('ignores legacy chapter records and consumes a new handoff only once in its tab', async () => {
    await settle(record(CHAPTER_5, position))
    expect(await ready()).toEqual({ ok: true, position: null })

    expect(await begin(await display())).toEqual({ ok: true })
    expect(chrome.tabs.update).toHaveBeenCalledWith(1, { url: CHAPTER_5 })
    jest.mocked(chrome.tabs.query).mockResolvedValueOnce([{ id: 1, windowId: 2, active: true }])
    jest.mocked(chrome.scripting.executeScript).mockResolvedValueOnce([
      { frameId: 0, documentId: 'arrival' },
    ]).mockResolvedValueOnce([{ frameId: 0, documentId: 'arrival' }])
    jest.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce({ bookKey: CHAPTER_BOOK, sourceUrl: CHAPTER_5 })
      .mockResolvedValueOnce({ bookKey: CHAPTER_BOOK, sourceUrl: CHAPTER_5 })
    expect(await send({ type: 'getReadingSnapshot' }, 1, panelSender)).toMatchObject({ position })
    expect(await ready(arrival, 2)).not.toHaveProperty('reveal')
    const first = ready(arrival)
    const duplicate = ready(arrival)
    expect(await first).toMatchObject({ position, reveal: true })
    expect(await duplicate).not.toHaveProperty('reveal')
    expect(storedBooks()?.[CHAPTER_5]?.position).toEqual(position)
  })

  it.each([
    ['a different frame', { frameId: 1 }],
    ['a different document', { documentId: 'stale' }],
    ['a different chapter', { url: CHAPTER_5 }],
    ['a different edition', { url: BOOK }],
  ])('rejects a prompt clicked from %s', async (_label, overrides) => {
    expect(await begin(await display(), { ...origin, ...overrides })).toEqual({ ok: false })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it('rejects a stale prompt when a newer position has been recorded', async () => {
    const offer = await display()
    await settle(record(CHAPTER_BOOK, anchor('A newer sentence.', 300, CHAPTER_5)))
    expect(await begin(offer)).toEqual({ ok: false })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it('rejects an anchor from another edition stored under the chapter key', async () => {
    await settle(record(CHAPTER_BOOK, anchor('From the single page.', 200)))
    expect(await ready()).toEqual({ ok: true, position: null })
  })

  it('rejects an offer after switching accounts even when the new user has the same anchor', async () => {
    const offer = await display()
    signedInAs = 'user-b'
    await settle(record(CHAPTER_BOOK, position))
    expect(await begin(offer)).toEqual({ ok: false })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it.each(['wrong book', 'wrong destination', 'startup failure', 'tab closed', 'sign-out'])(
    'discards a pending handoff on %s', async reason => {
      expect(await begin(await display())).toEqual({ ok: true })
      if (reason === 'wrong book') await ready(arrival, 1, BOOK)
      if (reason === 'wrong destination') {
        await ready({ ...arrival, url: 'https://example.com/redirected' })
      }
      if (reason === 'startup failure') await send({ type: 'clearReadingPositionHandoff' }, 1, arrival)
      if (reason === 'tab closed') closeTab(1)
      if (reason === 'sign-out') {
        signedInAs = null
        await send({ type: 'accountSignedOut' })
        expect(await ready(arrival)).toEqual({ ok: false, code: 'signed-out' })
        signedInAs = 'user-a'
        // Opening after sign-in restores the saved position, with no pending jump.
        await open(BOOK)
      }
      const result = await ready(arrival)
      expect(result).toMatchObject({ position })
      expect(result).not.toHaveProperty('reveal')
    }
  )

  it('drops a handoff when the navigation fails', async () => {
    ;(chrome.tabs.update as jest.Mock).mockRejectedValueOnce(new Error('Tab gone'))
    expect(await begin(await display())).toEqual({ ok: false })
    const result = await ready(arrival)
    expect(result).toMatchObject({ position })
    expect(result).not.toHaveProperty('reveal')
  })

  it.each(['starting', 'consuming'])('fences an in-flight handoff while %s', async step => {
    const offer = await display()
    if (step === 'consuming') expect(await begin(offer)).toEqual({ ok: true })
    const remove = chrome.storage.session.remove as jest.Mock
    const removeStored = remove.getMockImplementation()!
    let signOut: ReturnType<typeof send> | undefined
    remove.mockImplementationOnce((key: string) => {
      signedInAs = null
      signOut = send({ type: 'accountSignedOut' })
      return removeStored(key)
    })

    const result = step === 'starting' ? await begin(offer) : await ready(arrival)
    await signOut
    expect(result).toMatchObject({ ok: false })
    expect(result).not.toHaveProperty('position')
    expect(chrome.tabs.update).toHaveBeenCalledTimes(step === 'starting' ? 0 : 1)
  })
})

describe('recording a reading position', () => {
  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  })
  it('writes the anchor under the signed-in user and the book key once the 2 s debounce ends', async () => {
    const pending = record(BOOK, anchor('It was a dark night.', 100))

    await jest.advanceTimersByTimeAsync(1900)
    expect(storedSentence()).toBeUndefined()

    expect(await settle(pending)).toEqual({ ok: true })
    expect(storedSentence()).toBe('It was a dark night.')
  })

  it('keeps the newest action by occurrence time when tabs report out of order', async () => {
    const newer = record(BOOK, anchor('Read in tab one.', 200), 1)
    const older = record(BOOK, anchor('Read earlier in tab two.', 100), 2)

    expect(await settle(newer)).toEqual({ ok: true })
    expect(await older).toEqual({ ok: true })
    expect(storedSentence()).toBe('Read in tab one.')
  })

  it.each(['true', 'false'])(
    'preserves pinned sentences on a position write with the flag set to %s',
    async flag => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = flag
      jest.setSystemTime(10_000)
      const pins = [
        { id: 'existing-pin', anchor: anchor('A pinned sentence.', 100) },
      ]
      local[KEY_A] = {
        books: {
          [BOOK]: {
            position: anchor('The previous position.', 200),
            touchedAt: 9_000,
            pins,
          },
        },
      }
      const position = anchor('The new position.', 300)

      expect(await settle(record(BOOK, position))).toEqual({ ok: true })
      expect(storedBooks()?.[BOOK]).toEqual({ position, touchedAt: 12_000, pins })
    }
  )

  it('keeps the stored position when a delayed action is older than it', async () => {
    await settle(record(BOOK, anchor('The latest sentence.', 300)))

    await settle(record(BOOK, anchor('A stale sentence.', 100)))

    expect(storedSentence()).toBe('The latest sentence.')
  })

  it('loses no book when tabs write two books in the same window', async () => {
    const first = record(BOOK, anchor('First book.', 100), 1)
    const second = record(
      OTHER_BOOK,
      anchor('Second book.', 110, OTHER_BOOK),
      2
    )

    await settle(Promise.all([first, second]))

    expect(storedSentence(BOOK)).toBe('First book.')
    expect(storedSentence(OTHER_BOOK)).toBe('Second book.')
  })

  it('writes at once when a hidden or unloading tab asks for a flush', async () => {
    const pending = record(BOOK, anchor('Before the tab hid.', 100))

    await send({ type: 'flushReadingPositions' })

    expect(storedSentence()).toBe('Before the tab hid.')
    expect(await pending).toEqual({ ok: true })
  })
})

describe('rejected actions keep the previous position', () => {
  beforeEach(async () => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    await settle(record(BOOK, anchor('The previous sentence.', 100)))
  })

  it('skips a sentence over 1 KB of UTF-8 without truncating it', async () => {
    // 600 characters, 1200 bytes.
    const result = await settle(record(BOOK, anchor('é'.repeat(600), 200)))

    expect(result).toEqual({ ok: false, code: 'sentence-too-large' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('rejects an anchor whose source URL is not a normalized page address', async () => {
    const result = await settle(
      record(BOOK, anchor('Elsewhere.', 200, 'chrome://extensions/'))
    )

    expect(result).toEqual({ ok: false, code: 'invalid-anchor' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('reports a failed write, keeps the previous position and writes again next time', async () => {
    failingSets = 1

    const failed = await settle(record(BOOK, anchor('Lost write.', 200)))

    expect(failed).toEqual({ ok: false, code: 'write-failed' })
    expect(storedSentence()).toBe('The previous sentence.')

    await settle(record(BOOK, anchor('Next write.', 300)))
    expect(storedSentence()).toBe('Next write.')
  })

  it('reports a failed flush instead of success and keeps the previous position', async () => {
    failingSets = 1
    const pending = record(BOOK, anchor('Lost on flush.', 200))

    const reply = await send({ type: 'flushReadingPositions' })

    expect(reply).toEqual({ ok: false, code: 'write-failed' })
    expect(await pending).toEqual({ ok: false, code: 'write-failed' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('waits for an in-flight write and reports its failure on flush', async () => {
    let failWrite!: () => void
    let writeStarted!: () => void
    const started = new Promise<void>(resolve => { writeStarted = resolve })
    ;(chrome.storage.local.set as jest.Mock).mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => {
        failWrite = () => reject(new Error('write failed'))
        writeStarted()
      })
    )
    const pending = record(BOOK, anchor('Lost in flight.', 200))
    await jest.advanceTimersByTimeAsync(2000)
    await started

    const flush = send({ type: 'flushReadingPositions' })
    failWrite()

    expect(await flush).toEqual({ ok: false, code: 'write-failed' })
    expect(await pending).toEqual({ ok: false, code: 'write-failed' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('refuses a write that would take the feature past 4 MB across all accounts', async () => {
    local[KEY_B] = {
      books: { [OTHER_BOOK]: { filler: 'x'.repeat(4_194_000) } },
    }

    const result = await settle(
      record(BOOK, anchor('One sentence too many.', 200))
    )

    expect(result).toEqual({ ok: false, code: 'storage-full' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('refuses a write that would overrun the quota the extension shares', async () => {
    local.enxSwLog = 'x'.repeat(10_485_600)

    const result = await settle(
      record(BOOK, anchor('There is no room left for this one.', 200))
    )

    expect(result).toEqual({ ok: false, code: 'storage-full' })
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('loses only the pending action when the worker restarts during the debounce', async () => {
    void record(BOOK, anchor('Pending when the worker died.', 200))
    await jest.advanceTimersByTimeAsync(500)
    jest.clearAllTimers()
    __restartReadingPositionWriterForTests()

    expect(await open(BOOK)).toMatchObject({
      ok: true,
      position: { sentence: 'The previous sentence.' },
    })
    await jest.advanceTimersByTimeAsync(5000)
    expect(storedSentence()).toBe('The previous sentence.')
  })
})

describe('accounts', () => {
  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  })
  it('records and shows nothing while signed out', async () => {
    signedInAs = null

    expect(await settle(record(BOOK, anchor('Nobody.', 100)))).toEqual({
      ok: false,
      code: 'signed-out',
    })
    expect(await open(BOOK)).toEqual({ ok: false, code: 'signed-out' })
    expect(Object.keys(local)).not.toContain(KEY_A)
  })

  it('writes a pending action to the account that made it after a switch, and restores it on re-login', async () => {
    const pending = record(BOOK, anchor('User A was reading this.', 100))
    await jest.advanceTimersByTimeAsync(100)
    signedInAs = 'user-b'

    expect(await settle(pending)).toEqual({ ok: true })
    expect(storedSentence(BOOK, KEY_A)).toBe('User A was reading this.')
    expect(local[KEY_B]).toBeUndefined()
    expect(await open(BOOK)).toEqual({ ok: true, position: null })

    signedInAs = null
    expect(await open(BOOK)).toEqual({ ok: false, code: 'signed-out' })

    signedInAs = 'user-a'
    expect(await open(BOOK)).toMatchObject({
      ok: true,
      position: { sentence: 'User A was reading this.' },
    })
  })
})

describe('the 20-book cap', () => {
  const bookUrl = (n: number) => `https://example.com/book-${n}`

  beforeEach(async () => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    for (let n = 1; n <= 20; n++) {
      await settle(record(bookUrl(n), anchor(`Book ${n}.`, n, bookUrl(n))))
    }
  })

  it('evicts the book least recently opened or written', async () => {
    await open(bookUrl(1))

    await settle(record(bookUrl(21), anchor('Book 21.', 21, bookUrl(21))))

    const books = Object.keys(storedBooks() ?? {})
    expect(books).toHaveLength(20)
    expect(books).toContain(bookUrl(1))
    expect(books).not.toContain(bookUrl(2))
    expect(books).toContain(bookUrl(21))
  })

  it('creates no record when a page with no position is opened', async () => {
    expect(await open(bookUrl(99))).toEqual({ ok: true, position: null })

    expect(Object.keys(storedBooks() ?? {})).toHaveLength(20)
    expect(storedBooks()?.[bookUrl(99)]).toBeUndefined()
  })

  it('keeps disabled pins when recording evicts the oldest reading position', async () => {
    const oldest = storedBooks()![bookUrl(1)]
    const pins = [{ id: 'saved-pin', anchor: oldest.position }]
    Object.assign(oldest, { pins })

    expect(await settle(record(BOOK, anchor('New position.', 21)))).toEqual({
      ok: true,
    })

    expect(storedBooks()?.[bookUrl(1)]).toEqual({
      pins,
      touchedAt: oldest.touchedAt,
    })
    expect(Object.values(storedBooks()!).filter(book => book.position)).toHaveLength(20)
  })

  it('evicts a book and its pins together when pinning a new book', async () => {
    const evicted = storedBooks()![bookUrl(1)]
    Object.assign(evicted, {
      pins: [{ id: 'evicted', anchor: evicted.position }],
    })
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 1, windowId: 2, active: true },
    ])
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    expect(await pin()).toMatchObject({ ok: true })
    expect(Object.keys(storedBooks()!)).toHaveLength(20)
    expect(storedBooks()?.[bookUrl(1)]).toBeUndefined()
    expect(storedBooks()?.[BOOK]).toMatchObject({ pins: [{ id: expect.any(String) }] })
  })
})

it('logs neither the sentence nor the page address', async () => {
  process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  const sentence = 'A private sentence about Mr. Darcy.'
  failingSets = 1

  await settle(record(BOOK, anchor(sentence, 100)))
  await settle(record(BOOK, anchor('é'.repeat(600), 200)))

  const logged = JSON.stringify(
    [console.log, console.warn, console.error].flatMap(
      fn => (fn as jest.Mock).mock.calls
    )
  )
  expect(logged).not.toContain('Mr. Darcy')
  expect(logged).not.toContain('standardebooks.org')
  expect(JSON.stringify(local.enxSwLog ?? [])).not.toContain('Mr. Darcy')
})

describe('feature flag gates', () => {
  const seededPosition = anchor('Seeded position.', 200)
  const seededPin = { id: 'seeded-pin', anchor: anchor('Seeded pin.', 150) }
  const seededHandoff = {
    token: 'seeded-offer',
    owner: 'user-a',
    from: { url: CHAPTER_2, bookKey: CHAPTER_BOOK, tabId: 1, documentId: 'doc-1' },
    anchor: anchor('Chapter handoff.', 180, CHAPTER_5),
    navigating: false,
  }

  const seed = () => {
    local[KEY_A] = {
      books: {
        [BOOK]: { position: seededPosition, pins: [seededPin], touchedAt: 1000 },
      },
    }
    session['readingPositionHandoff:1'] = clone(seededHandoff)
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 1, windowId: 2, active: true, url: BOOK },
    ])
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { frameId: 0, documentId: 'doc-1' },
    ])
    jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, msg) =>
      msg.action === 'getReadingDocument'
        ? { bookKey: BOOK, sourceUrl: BOOK }
        : { success: true }
    )
  }

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'gates snapshots and jump variants for pins=%s, positions=%s',
    async (pinsOn, positionsOn) => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = String(pinsOn)
      process.env.VITE_READING_POSITIONS_ENABLED = String(positionsOn)
      seed()
      jest.clearAllMocks()

      const snapshot = await send({ type: 'getReadingSnapshot' }, 1, panelSender)
      if (!pinsOn && !positionsOn) {
        expect(snapshot).toBeNull()
        expect(chrome.storage.local.get).not.toHaveBeenCalled()
        expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
        expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
      } else {
        expect(snapshot).toEqual({
          owner: 'user-a',
          documentId: 'doc-1',
          bookKey: BOOK,
          sourceUrl: BOOK,
          position: positionsOn ? seededPosition : null,
          pins: pinsOn ? [seededPin] : [],
        })
      }

      jest.clearAllMocks()
      const positionJump = await send(
        {
          type: 'jumpToReadingAnchor',
          owner: 'user-a',
          bookKey: BOOK,
          documentId: 'doc-1',
          position: seededPosition,
        },
        1,
        panelSender
      )
      expect(positionJump).toEqual({ success: positionsOn })
      if (!positionsOn) {
        expect(chrome.storage.local.get).not.toHaveBeenCalled()
        expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
        expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
      }

      jest.clearAllMocks()
      const pinJump = await send(
        {
          type: 'jumpToReadingAnchor',
          owner: 'user-a',
          bookKey: BOOK,
          documentId: 'doc-1',
          pinId: seededPin.id,
        },
        1,
        panelSender
      )
      expect(pinJump).toEqual({ success: pinsOn })
      if (!pinsOn) {
        expect(chrome.storage.local.get).not.toHaveBeenCalled()
        expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
        expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
      }
    }
  )

  it.each([false, true])(
    'rejects position messages and skips lifecycle hooks without accessing or purging data when positions are off (pins=%s)',
    async pinsOn => {
      process.env.VITE_PINNED_SENTENCES_ENABLED = String(pinsOn)
      process.env.VITE_READING_POSITIONS_ENABLED = 'false'
      seed()
      const localBefore = clone(local)
      const sessionBefore = clone(session)
      jest.clearAllMocks()

      expect(await record(BOOK, anchor('Ignored.', 500))).toEqual({
        ok: false,
        code: 'disabled',
      })
      expect(await send({ type: 'flushReadingPositions' })).toEqual({
        ok: false,
        code: 'disabled',
      })
      expect(
        await send(
          { type: 'openReadingPosition', bookKey: CHAPTER_BOOK },
          1,
          { url: CHAPTER_2, documentId: 'doc-1', frameId: 0 }
        )
      ).toEqual({ ok: false, code: 'disabled' })
      expect(
        await send(
          { type: 'resumeReadingPosition', offer: 'seeded-offer' },
          1,
          { url: CHAPTER_2, documentId: 'doc-1', frameId: 0 }
        )
      ).toEqual({ ok: false, code: 'disabled' })
      expect(
        await send(
          { type: 'clearReadingPositionHandoff' },
          1,
          { url: CHAPTER_5, documentId: 'doc-2', frameId: 0 }
        )
      ).toEqual({ ok: false, code: 'disabled' })

      updateTab(1, { url: OTHER_BOOK })
      closeTab(1)
      signedInAs = null
      await send({ type: 'accountSignedOut' })
      await jest.advanceTimersByTimeAsync(2500)

      expect(local).toEqual(localBefore)
      expect(session['readingPositionHandoff:1']).toEqual(
        sessionBefore['readingPositionHandoff:1']
      )
      expect(chrome.storage.local.get).not.toHaveBeenCalled()
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
      expect(chrome.tabs.update).not.toHaveBeenCalled()
    }
  )

  it('pins-only pins and unpins without writing reading positions or evicting books', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    process.env.VITE_READING_POSITIONS_ENABLED = 'false'
    const books: Record<string, unknown> = {
      [BOOK]: { position: seededPosition, pins: [seededPin], touchedAt: 1000 },
    }
    for (let i = 1; i <= 19; i++) {
      const url = `https://example.com/book-${i}`
      books[url] = { position: anchor(`Book ${i}.`, i, url), touchedAt: i }
    }
    local[KEY_A] = { books }
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 1, windowId: 2, active: true, url: BOOK },
    ])

    const pinned = await pin()
    expect(pinned).toMatchObject({ ok: true, pinId: expect.any(String) })
    expect(storedBooks()?.[BOOK]).toEqual({
      position: seededPosition,
      touchedAt: 1000,
      pins: [
        seededPin,
        { id: pinned.pinId, anchor: { ...capturedSource().anchor, occurredAt: 300 } },
      ],
    })

    const newBookSource = {
      ...capturedSource(anchor('Fresh book pin.', 100, OTHER_BOOK)),
      bookKey: OTHER_BOOK,
    }
    const pinnedNew = await pin(newBookSource)
    expect(pinnedNew).toMatchObject({ ok: true, pinId: expect.any(String) })
    expect(Object.keys(storedBooks() ?? {})).toHaveLength(21)
    expect(storedBooks()?.[OTHER_BOOK]?.position).toBeUndefined()

    expect(await unpin(pinned.pinId)).toEqual({ ok: true })
    expect(storedBooks()?.[BOOK]).toEqual({
      position: seededPosition,
      touchedAt: 1000,
      pins: [seededPin],
    })
  })
})
