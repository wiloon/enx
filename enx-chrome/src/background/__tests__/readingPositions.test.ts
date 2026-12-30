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

import { createClient, emitSessionChange, fakeSession, selectWorkerAuth } from '@/test/fakeWorkerAuth'
// jscpd:ignore-end (the mocked config block ends here)
import type { AuthClient, SessionChangeListener } from '@/lib/auth/types'
import { deferred } from '@/test/deferred'
import { config } from '@/config/env'
import * as workerLog from '../swlog'
import {
  __resetClerkClientCacheForTests,
  __restartReadingPositionWriterForTests,
  captureReadingPositionContext,
  readingPositionApi,
} from '../background'

type MessageListener = (
  request: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
) => boolean | void
const messageListeners = jest.mocked(chrome.runtime.onMessage.addListener)
const onMessage: MessageListener = messageListeners.mock.calls[0][0]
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
let clerkSessionId: string | undefined
let local: Record<string, unknown>
let session: Record<string, unknown>
let failingSets: number
const workerDiagnostics = (log: jest.SpiedFunction<typeof workerLog.swlog>) => {
  const entries = [log, console.log, console.warn, console.error]
    .flatMap(spy => jest.mocked(spy).mock.calls.flat())
  return JSON.stringify(entries, (_, value) =>
    value instanceof Error ? value.message : value
  )
}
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

const reply = (status: number, body: unknown) => ({
  ok: status === 200,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
})

describe('worker reading-position API', () => {
  const bookKey = 'https://example.com/read?q=a+b%26c'
  const position = anchor('Private sentence.', 100, 'https://example.com/private-source')
  const route = 'http://localhost:8090/api/reading-positions'
  const context = () => captureReadingPositionContext('user-a')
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
      const diagnostics = workerDiagnostics(log)
      for (const secret of [...secrets, token.slice(-8), fresh.slice(-8), 'example.com', position.sentence]) {
        expect(diagnostics).not.toContain(secret)
      }
    } finally {
      log.mockRestore()
    }
  })
})

const sendTo = (listener: MessageListener) =>
  (request: unknown, tabId = 1, sender: chrome.runtime.MessageSender = {}) =>
    new Promise<Record<string, unknown>>(resolve => {
      listener(request, { tab: { id: tabId }, ...sender }, resolve as (r: unknown) => void)
    })
const send = sendTo(onMessage)
const wakeWorker = async () => {
  let listener!: SessionChangeListener
  const select = selectWorkerAuth.getMockImplementation()!
  selectWorkerAuth.mockImplementationOnce(auth => ({
    ...select(auth),
    registerSessionChangeListener: registered => { listener = registered },
  }))
  await jest.isolateModulesAsync(async () => {
    await import('../background')
  })
  return {
    deliver: sendTo(messageListeners.mock.lastCall![0]),
    changeSession: () => listener.onChange(Promise.resolve().then(listener.synchronize)),
  }
}
const record = (bookKey: string, a: ReturnType<typeof anchor>, tabId = 1) =>
  send(recordRequest(bookKey, a), tabId)
let positionSession: unknown
const recordRequest = (bookKey: string, a: ReturnType<typeof anchor>) =>
  ({ type: 'recordReadingPosition', bookKey, anchor: a, owner: 'user-a', positionSession })
const startClerkSession = () => {
  Object.assign(config.auth, { provider: 'clerk' })
  clerkSessionId = 'clerk-session-a'
}
const bindRecording = async () => {
  positionSession = (await send({ type: 'learningAccess' })).positionSession
  expect(positionSession).toEqual(expect.any(String))
}
const flush = () => send({ type: 'flushReadingPositions', positionSession })

const mockPositionHttp = () => {
  const http = jest.fn(async (_url: string, request: RequestInit) =>
    reply(200, { position: JSON.parse(String(request.body)).anchor })
  )
  global.fetch = http as unknown as typeof fetch
  return http
}
const putBodies = () =>
  jest.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
const open = (bookKey: string) => send(
  { type: 'openReadingPosition', bookKey, owner: 'user-a' },
  1, { url: bookKey, documentId: 'origin', frameId: 0 }
)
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
const seedPosition = (bookKey: string, position: ReturnType<typeof anchor>, key = KEY_A) => {
  const books = storedBooks(key)
  local[key] = { books: { ...books, [bookKey]: {
    ...books?.[bookKey], position, touchedAt: position.occurredAt,
  } } }
}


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
  Object.assign(config.auth, { provider: 'logto' })
  clerkSessionId = undefined
  positionSession = undefined
  local = {}
  failingSets = 0
  createClient.mockImplementation(async () => ({
    hasSession: () => Boolean(signedInAs),
    subject: () => signedInAs,
    sessionId: clerkSessionId === undefined ? undefined : () => clerkSessionId ?? null,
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
    seedPosition(CHAPTER_BOOK, position)
    await jest.advanceTimersByTimeAsync(1)
    const stored = clone(local[KEY_A])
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
    expect(local[KEY_A]).toEqual(stored)
  })

  it('reveals only the persisted pin in the current account and document', async () => {
    const saved = await pin()
    seedPosition(BOOK, anchor('Later position.', 500))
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
    seedPosition(BOOK, anchor('Intervening lookup.', 200))
    seedPosition(OTHER_BOOK, anchor('Book B.', 250, OTHER_BOOK))
    const source = capturedSource()
    const expected = { ...source.anchor, occurredAt: 300 }
    mockPositionHttp()
    await bindRecording()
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
    servePosition(null)
    setLive(origin)
  })
  const position = anchor('A sentence in chapter five.', 200, CHAPTER_5)
  const origin = { url: `${CHAPTER_2}?utm_source=feed#start`, documentId: 'origin', frameId: 0 }
  const arrival = { url: CHAPTER_5, documentId: 'arrival', frameId: 0 }
  const setLive = (sender: typeof origin) => {
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([
      { frameId: 0, documentId: sender.documentId },
    ])
    jest.mocked(chrome.tabs.sendMessage).mockResolvedValue({
      bookKey: CHAPTER_BOOK, sourceUrl: sender.url.split('?', 1)[0],
    })
  }
  const servePosition = (position: ReturnType<typeof anchor> | null) => {
    global.fetch = jest.fn().mockResolvedValue(reply(200, { position }))
  }
  const ready = (sender = origin, tab = 1, bookKey = CHAPTER_BOOK) => {
    setLive(sender)
    return send({ type: 'openReadingPosition', bookKey, owner: 'user-a' }, tab, sender)
  }
  const begin = (offer: unknown, sender = origin, tab = 1) =>
    send({ type: 'resumeReadingPosition', offer }, tab, sender)

  it('settles an account switch while a chapter position read is held', async () => {
    const pending = deferred<Response>()
    const http = jest.fn().mockReturnValueOnce(pending.promise)
      .mockResolvedValue(reply(200, { position }))
    global.fetch = http
    const worker = await wakeWorker()
    const openChapter = (owner: string) => worker.deliver(
      { type: 'openReadingPosition', bookKey: CHAPTER_BOOK, owner }, 1, origin
    )
    const old = openChapter('user-a')
    await jest.advanceTimersByTimeAsync(0)
    expect(http).toHaveBeenCalledTimes(1)

    signedInAs = 'user-b'
    const changed = jest.fn()
    const switching = worker.changeSession().then(changed)
    await jest.advanceTimersByTimeAsync(0)
    expect(changed).toHaveBeenCalledTimes(1)
    await switching
    pending.resolve(reply(200, { position }) as Response)
    expect(await old).toMatchObject({ ok: false })
    expect(await openChapter('user-b')).toMatchObject({ position, offer: expect.any(String) })
  })

  const display = async (saved = position) => {
    servePosition(saved)
    const shown = await ready()
    expect(shown).toMatchObject({ position: saved, offer: expect.any(String) })
    return shown.offer
  }

  it('ignores legacy chapter records and consumes a new handoff only once in its tab', async () => {
    seedPosition(CHAPTER_5, position)
    expect(await ready()).toEqual({ ok: true, position: null })

    expect(await begin(await display())).toEqual({ ok: true })
    expect(chrome.tabs.update).toHaveBeenCalledWith(1, { url: CHAPTER_5 })
    seedPosition(CHAPTER_BOOK, position)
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

  it.each([
    ['same-page', CHAPTER_2, null],
    ['same-page', CHAPTER_2, anchor('A newer sentence.', 300, CHAPTER_2)],
    ['cross-chapter', CHAPTER_5, null],
    ['cross-chapter', CHAPTER_5, anchor('A newer sentence.', 300, CHAPTER_5)],
  ])('rejects a stale %s prompt at %s with latest position %j', async (_kind, url, latest) => {
    const offer = await display({ ...position, sourceUrl: url })
    servePosition(latest)
    expect(await begin(offer)).toEqual({ ok: false })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })

  it.each(['replacement', 'reload'])('drops a chapter click on document %s during revalidation', async change => {
    const offer = await display()
    const pending = deferred<Response>()
    global.fetch = jest.fn().mockReturnValueOnce(pending.promise)
      .mockResolvedValue(reply(200, { position }))
    const clicked = begin(offer)
    await jest.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    if (change === 'reload') updateTab(1, { status: 'loading' })
    else setLive({ ...origin, documentId: 'replacement' })
    pending.resolve(reply(200, { position }) as Response)
    expect(await clicked).toEqual({ ok: false })
    expect(chrome.tabs.update).not.toHaveBeenCalled()
    expect(await ready(arrival)).not.toHaveProperty('reveal')
  })

  it('rejects an anchor from another edition stored under the chapter key', async () => {
    servePosition(anchor('From the single page.', 200))
    expect(await ready()).toEqual({ ok: true, position: null })
  })

  it('accepts an unchanged position after Chrome storage reorders its fields', async () => {
    const samePage = { ...position, sourceUrl: CHAPTER_2 }
    const offer = await display(samePage)
    const stored = session['readingPositionHandoff:1'] as { anchor: typeof samePage }
    stored.anchor = Object.fromEntries(Object.entries(stored.anchor).sort()) as typeof samePage
    expect(await begin(offer)).toEqual({ ok: true })
  })

  it('rejects an offer after switching accounts even when the new user has the same anchor', async () => {
    const offer = await display()
    signedInAs = 'user-b'
    servePosition(position)
    await emitSessionChange()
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
        await emitSessionChange()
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
  beforeEach(async () => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    mockPositionHttp()
    await bindRecording()
    seedPosition(BOOK, anchor('The previous sentence.', 50))
  })

  it('sends one authenticated PUT per book with its newest action after debounce', async () => {
    const legacy = clone(local[KEY_A])
    const newest = anchor('Read in tab one.', 200)
    const other = anchor('Read in a second book.', 110, OTHER_BOOK)
    const pending = Promise.all([
      record(BOOK, newest),
      record(BOOK, anchor('Read earlier in tab two.', 100), 2),
      record(OTHER_BOOK, other, 2),
    ])

    await jest.advanceTimersByTimeAsync(1900)
    expect(fetch).not.toHaveBeenCalled()

    expect(await settle(pending)).toEqual(Array(3).fill({ ok: true }))
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [url, options] of jest.mocked(fetch).mock.calls) {
      expect(url).toBe('http://localhost:8090/api/reading-positions')
      expect(options).toMatchObject({ method: 'PUT', headers: { Authorization: 'Bearer jwt' } })
    }
    expect(putBodies()).toEqual(expect.arrayContaining([
      { bookKey: BOOK, anchor: newest },
      { bookKey: OTHER_BOOK, anchor: other },
    ]))
    expect(local[KEY_A]).toEqual(legacy)
  })

  it('writes at once when a hidden or unloading tab asks for a flush', async () => {
    const position = anchor('Before the tab hid.', 100)
    const pending = record(BOOK, position)

    expect(await flush()).toEqual({ ok: true })
    expect(await pending).toEqual({ ok: true })
    expect(putBodies()).toEqual([{ bookKey: BOOK, anchor: position }])
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it.each([
    ['sentence-too-large', anchor('é'.repeat(600), 200)],
    ['invalid-anchor', anchor('Elsewhere.', 200, 'chrome://extensions/')],
  ])('returns %s without sending the position', async (code, position) => {
    expect(await settle(record(BOOK, position))).toEqual({ ok: false, code })
    expect(fetch).not.toHaveBeenCalled()
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('logs neither the sentence nor the page address when an automatic PUT fails', async () => {
    const position = anchor('A private sentence about Mr. Darcy.', 100)
    const log = jest.spyOn(workerLog, 'swlog')
    jest.mocked(fetch).mockResolvedValueOnce(reply(500, { error: position }))
    try {
      expect(await settle(record(BOOK, position))).toEqual({ ok: false, code: 'write-failed' })
      expect(putBodies()).toEqual([{ bookKey: BOOK, anchor: position }])
      expect(log).toHaveBeenCalledWith('reading-positions: HTTP failure')
      const diagnostics = workerDiagnostics(log)
      expect(diagnostics).not.toContain('Mr. Darcy')
      expect(diagnostics).not.toContain('standardebooks.org')
    } finally {
      log.mockRestore()
    }
  })

  it.each([
    [500, {}],
    [503, { code: 'feature_disabled' }],
  ])('reports a failed PUT with status %s to the action and its flush, then writes again next time', async (status, body) => {
    const started = deferred<void>()
    const response = deferred<ReturnType<typeof reply>>()
    jest.mocked(fetch).mockImplementationOnce(async () => {
      started.resolve()
      return await response.promise as Response
    })
    const pending = record(BOOK, anchor('Lost in flight.', 200))
    await jest.advanceTimersByTimeAsync(2000)
    await started.promise
    const flushed = flush()
    response.resolve(reply(status, body))

    expect(await flushed).toEqual({ ok: false, code: 'write-failed' })
    expect(await pending).toEqual({ ok: false, code: 'write-failed' })
    expect(await settle(record(BOOK, anchor('Next write.', 300)))).toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(storedSentence()).toBe('The previous sentence.')
  })

  it('loses only the pending action when the worker restarts during the debounce', async () => {
    void record(BOOK, anchor('Pending when the worker died.', 200))
    await jest.advanceTimersByTimeAsync(500)
    jest.clearAllTimers()
    __restartReadingPositionWriterForTests()

    await jest.advanceTimersByTimeAsync(5000)
    expect(fetch).not.toHaveBeenCalled()
    expect(storedSentence()).toBe('The previous sentence.')
  })
})

describe('accounts', () => {
  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
  })
  it.each(['Clerk', 'Logto'])('records and flushes with the same %s session after a cold worker wake', async provider => {
    if (provider === 'Clerk') startClerkSession()
    mockPositionHttp()
    await bindRecording()
    const { deliver: afterWake } = await wakeWorker()
    const position = anchor('Read after the worker was evicted.', 100)
    const pending = afterWake(recordRequest(BOOK, position))

    expect(await afterWake({ type: 'flushReadingPositions', positionSession })).toEqual({ ok: true })
    expect(await pending).toEqual({ ok: true })
    expect(putBodies()).toEqual([{ bookKey: BOOK, anchor: position }])
  })
  it('fences a cold receipt superseded by a Clerk session notification', async () => {
    startClerkSession()
    mockPositionHttp()
    await bindRecording()
    const initialClient = deferred<AuthClient>()
    createClient.mockReturnValueOnce(initialClient.promise)
    const { deliver, changeSession } = await wakeWorker()
    const action = deliver(recordRequest(BOOK, anchor('Read during a session check.', 100)))
    const flushing = deliver({ type: 'flushReadingPositions', positionSession })

    await changeSession()
    initialClient.resolve({ ...fakeSession('user-a'), sessionId: () => 'clerk-session-a' })

    expect(await settle(action)).toEqual({ ok: false, code: 'signed-out' })
    expect(await flushing).toEqual({ ok: false, code: 'signed-out' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([false, true])('keeps a recorded action across a Clerk resync only if the session is the same (changed=%s)', async changed => {
    startClerkSession()
    mockPositionHttp()
    await bindRecording()
    const pending = record(BOOK, anchor('Before the resync.', 100))
    await jest.advanceTimersByTimeAsync(100)
    if (changed) clerkSessionId = 'clerk-session-b'
    await emitSessionChange()

    const result = await settle(pending)
    if (changed) {
      expect(result).toEqual({ ok: false, code: 'signed-out' })
      expect(fetch).not.toHaveBeenCalled()
    } else {
      expect(result).toEqual({ ok: true })
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  })
  it.each([
    ['Clerk', 'warm'],
    ['Logto', 'warm'],
    ['Clerk', 'cold'],
    ['Logto', 'cold'],
  ])('rejects delivery from before a same-account %s re-login on a %s worker', async (provider, temperature) => {
    if (provider === 'Clerk') startClerkSession()
    mockPositionHttp()
    await bindRecording()
    const action = recordRequest(BOOK, anchor('From the previous session.', 100))
    if (provider === 'Clerk') clerkSessionId = 'clerk-session-b'
    if (temperature === 'warm' && provider === 'Logto') await send({ type: 'accountSignedOut' })
    if (temperature === 'warm' || provider === 'Logto') {
      await emitSessionChange()
    }
    const deliver = temperature === 'cold' ? (await wakeWorker()).deliver : send

    expect(await settle(deliver(action))).toEqual({ ok: false, code: 'signed-out' })
    expect(await deliver({ type: 'flushReadingPositions', positionSession })).toEqual({
      ok: false, code: 'signed-out',
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(local[KEY_A]).toBeUndefined()
  })

  it.each([200, 401])('discards a PUT response with status %s after same-account re-login', async status => {
    startClerkSession()
    const response = deferred<ReturnType<typeof reply>>()
    const http = mockPositionHttp()
    http.mockReturnValueOnce(response.promise)
    await bindRecording()
    const position = anchor('Before the re-login.', 100)
    const pending = record(BOOK, position)
    await jest.advanceTimersByTimeAsync(2000)
    expect(http).toHaveBeenCalledTimes(1)

    clerkSessionId = 'clerk-session-b'
    await emitSessionChange()
    response.resolve(reply(status, { position }))

    expect(await settle(pending)).toEqual({ ok: false, code: 'signed-out' })
    expect(http).toHaveBeenCalledTimes(1)
    expect(local[KEY_A]).toBeUndefined()
  })
  it('records and shows nothing while signed out', async () => {
    signedInAs = null
    global.fetch = jest.fn()

    expect(await settle(record(BOOK, anchor('Nobody.', 100)))).toEqual({
      ok: false,
      code: 'signed-out',
    })
    expect(await open(BOOK)).toEqual({ ok: false, code: 'signed-out' })
    expect(Object.keys(local)).not.toContain(KEY_A)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['debounce', 'flush'])('drops a pending action after switching accounts before %s', async path => {
    mockPositionHttp()
    await bindRecording()
    seedPosition(BOOK, anchor('User A’s legacy position.', 50))
    const legacy = clone(local[KEY_A])
    const pending = record(BOOK, anchor('User A was reading this.', 100))
    await jest.advanceTimersByTimeAsync(100)
    signedInAs = 'user-b'
    await emitSessionChange()

    if (path === 'flush')
      expect(await flush()).toEqual({ ok: false, code: 'signed-out' })
    expect(await settle(pending)).toEqual({ ok: false, code: 'signed-out' })
    expect(fetch).not.toHaveBeenCalled()
    expect(local[KEY_A]).toEqual(legacy)
    expect(local[KEY_B]).toBeUndefined()
  })
})

describe('the legacy 20-book cap', () => {
  const bookUrl = (n: number) => `https://example.com/book-${n}`

  beforeEach(() => {
    process.env.VITE_READING_POSITIONS_ENABLED = 'true'
    for (let n = 1; n <= 20; n++) {
      seedPosition(bookUrl(n), anchor(`Book ${n}.`, n, bookUrl(n)))
    }
  })

  it('creates no record when a page with no position is opened', async () => {
    global.fetch = jest.fn().mockResolvedValue(reply(200, { position: null }))
    expect(await open(bookUrl(99))).toEqual({ ok: true, position: null })
    expect(Object.keys(storedBooks() ?? {})).toHaveLength(20)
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
