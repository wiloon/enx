import {
  setStoredThemePreference,
  onThemePreferenceChange,
  THEME_PREFERENCE_KEY,
} from '@/config/preferences'
import { sentenceSource } from '@/test/sentenceSource'
import { activationTop, createActivationState } from '@/test/activationFixture'
import { deferred } from '@/test/deferred'
import { createElement } from 'react'
import { act, render, screen } from '@testing-library/react'
import Options from '@/options/Options'
import { STATS_QUEUE_STORAGE_KEY, type QueuedReport } from '@/background/statsReporter'
import type { PendingSentenceContext } from '@/types'
// Avoid loading the real env.ts (uses `import.meta`, which ts-jest can't parse
// under CommonJS).
jest.mock('@/config/env', () => ({
  config: {
    apiBaseUrl: 'http://localhost:8090',
    frontendBaseUrl: 'http://localhost:3000',
    auth: {
      provider: 'clerk',
      publishableKey: 'pk_test_x',
      // Deliberately not the website origin: in production the sync host is
      // Clerk's Frontend API (clerk.catglish.com), and the sign-in tab must still
      // go to the website.
      syncHost: 'https://clerk.localhost.test',
    },
    uiOrigins: [
      'http://localhost:3000',
      'https://enx.wiloon.lab',
      'https://enx.wiloon.com',
    ],
    environment: 'test',
  },
}))

// `setClerkSession` controls the session reported by the fake adapter.
const getToken = jest.fn<Promise<string | null>, [{ forceRefresh?: boolean }?]>()
let clerkUserId = 'user-a'
let clerkSession: { getToken: typeof getToken } | null = { getToken }

// Re-installed on every setClerkSession() call because it runs after each
// describe block's jest.resetAllMocks(), which wipes mockImplementation --
// see the "Captured at import time" comment below for the same gotcha.
function installCreateClientMock() {
  createClient.mockImplementation(async () => fakeSessionClient())
}

function fakeSessionClient(
  session: () => typeof clerkSession = () => clerkSession,
  subject: () => string | null = () => clerkUserId
): AuthClient {
  return {
    hasSession: () => Boolean(session()),
    subject: () => (session() ? subject() : null),
    getToken: async options => (await session()?.getToken(options)) ?? null,
    classifySession: async () => (session() ? 'present' : 'absent'),
  }
}

function setClerkSession(token: string | null) {
  installCreateClientMock()
  if (token === null) {
    clerkSession = null
  } else {
    clerkSession = { getToken }
    getToken.mockResolvedValue(token)
  }
}

// A real expiry: the force-refreshed mint gets no token, and the recheck
// that follows finds Clerk signed out, so no replay goes out (#688). A replay
// that carried a fresh token is an unverified session instead (#686,
// sessionUnverified.test.ts).
function expireOnForcedMint() {
  getToken.mockImplementation(async options => {
    if (!options?.forceRefresh) return 'clerk-session-jwt'
    clerkSession = null
    return null
  })
}

jest.mock('@/lib/auth/selectWorkerAuth', () => {
  const fake = jest.requireActual(
    '@/test/fakeWorkerAuth'
  ) as typeof import('@/test/fakeWorkerAuth')
  return {
    selectWorkerAuth: (config: Parameters<typeof fake.selectWorkerAuth>[0]) => {
      const adapter = fake.selectWorkerAuth(config)
      return {
        ...adapter,
        registerSessionChangeListener: (
          ...args: Parameters<typeof adapter.registerSessionChangeListener>
        ) => {
          mockRegisteredSessionListener = true
          adapter.registerSessionChangeListener(...args)
        },
      }
    },
  }
})
let mockRegisteredSessionListener = false

import {
  captureLearningModeAction,
  createPopupLearningModeTarget,
} from '@/lib/learningModeActivation'
import {
  DOCUMENT_DISCOVERY_MARKER,
  readDocumentDiscoveryMarker,
} from '@/lib/documentDiscovery'
import {
  createClient,
  emitSessionChange,
  fakeSession,
  selectWorkerAuth,
} from '@/test/fakeWorkerAuth'
import { noReceiverError, routeToFrame } from '@/test/frameMessaging'
import type { AuthClient } from '@/lib/auth'
import { TOGGLE_LEARNING_MODE_COMMAND } from '@/lib/learningModeCommand'
import { sanitizePageUrl } from '@/lib/pageReport'
import { ACCOUNT_CHANGED_MESSAGE } from '@/lib/panelAccountFence'
import { readCachedPreferences, watchCachedPreferences } from '@/lib/serverPreferences'
import {
  makeApiRequest,
  NETWORK_ERROR_MESSAGE,
  SERVICE_UNAVAILABLE_MESSAGE,
  handleGetPopupSummary,
  handleGetReviewWords,
  SESSION_SYNC_RETRY_DELAYS_MS,
  clearTabSidePanelSession,
  __resetClerkClientCacheForTests,
} from '../background'
import { createFakePanelHistoryDeps } from '@/test/fakePanelHistoryDeps'
import {
  createPanelHistoryStore,
  panelHistoryKey,
} from '@/lib/panelHistoryStore'
import {
  applySplitPartnerTabs,
  resetSplitPartnerCache,
  startSplitPartnerCache,
} from '@/lib/splitViewPartnerCache'

// Captured at import time, before any test's resetAllMocks() wipes the
// addListener call history: importing ../background registers this as a
// top-level side effect.
const onMessageListener = (chrome.runtime.onMessage.addListener as jest.Mock)
  .mock.calls[0][0] as (
  request: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => boolean
const onActivationTabUpdated = jest.mocked(chrome.tabs.onUpdated.addListener).mock.calls[0][0]

const sendActivationMessage: NonNullable<Parameters<typeof captureLearningModeAction>[1]> =
  request => new Promise(resolve => onMessageListener(request, {
    url: chrome.runtime.getURL('popup.html'), documentId: 'popup',
  }, resolve))

const onCookieChanged = (chrome.cookies.onChanged.addListener as jest.Mock).mock
  .calls[0]?.[0]

// Snapshot at import time: registration is a module-load side effect.
const registeredAtLoad = mockRegisteredSessionListener

it('registers the cookie listener at module load through the selected adapter', () => {
  expect(selectWorkerAuth).toHaveBeenCalledWith(
    expect.objectContaining({
      provider: 'clerk',
      syncHost: 'https://clerk.localhost.test',
    })
  )
  // Registered synchronously by the adapter the selector returned (before any
  // await), so a matching cookie change can wake an evicted MV3 worker.
  expect(registeredAtLoad).toBe(true)
  expect(onCookieChanged).toEqual(expect.any(Function))
})

// ADR-019: the one web -> extension channel. enx-ui (an externally_connectable
// origin) is the only caller.
const onMessageExternalListener = (
  chrome.runtime.onMessageExternal.addListener as jest.Mock
).mock.calls[0][0] as (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
) => boolean | void

describe.each(['options', 'website'])('theme writer via %s', channel => {
  const key = THEME_PREFERENCE_KEY
  const untouched = { preference: 'system', updatedAt: null }
  const explicit = { preference: 'system', updatedAt: 0 }
  const dark = { preference: 'dark', updatedAt: 10 }
  const light = { preference: 'light', updatedAt: 20 }
  const get = jest.mocked(chrome.storage.local.get) as jest.Mock
  const set = jest.mocked(chrome.storage.local.set) as jest.Mock
  let stored: unknown

  const external = (record: unknown) =>
    new Promise(resolve =>
      onMessageExternalListener(
        { type: 'enx:set-theme', record },
        { origin: 'https://enx.wiloon.com' },
        resolve
      )
    )
  const internal = (record: unknown) =>
    new Promise(resolve =>
      onMessageListener({ type: 'setThemePreference', record }, {}, resolve)
    )
  const write = channel === 'website' ? external : internal
  const success = (record: unknown) =>
    channel === 'website' ? { ok: true, record } : { success: true, record }
  const failureReply =
    channel === 'website' ? { ok: false } : { success: false }

  beforeEach(() => {
    jest.clearAllMocks()
    setClerkSession(null)
    stored = dark
    get.mockImplementation(async () => ({ [key]: stored }))
    set.mockImplementation(async items => {
      stored = items[key]
    })
  })

  it.each([
    [undefined, explicit, explicit, true],
    [untouched, explicit, explicit, true],
    [dark, untouched, dark, false],
    [dark, { preference: 'light', updatedAt: 10 }, dark, false],
    [dark, explicit, dark, false],
    [dark, light, light, true],
  ])('reconciles %j with %j', async (initial, incoming, expected, writes) => {
    stored = initial
    expect(await write(incoming)).toEqual(success(expected))
    expect(stored).toEqual(expected)
    expect(set).toHaveBeenCalledTimes(writes ? 1 : 0)
  })

  it.each([
    undefined,
    null,
    {},
    { preference: 'blue', updatedAt: 10 },
    { preference: 'light', updatedAt: null },
    { preference: 'dark', updatedAt: -1 },
    { preference: 'dark', updatedAt: Infinity },
    { preference: 'dark', updatedAt: NaN },
  ])('rejects malformed record %j', async record => {
    expect(await write(record)).toEqual(failureReply)
    expect(set).not.toHaveBeenCalled()
    expect(stored).toEqual(dark)
  })

  it.each([false, true])(
    'serializes competing edits (mixed channels: %s)',
    async mixed => {
      const pending = deferred<void>()
      const changed = jest.fn()
      const off = onThemePreferenceChange(changed)
      const listener = jest
        .mocked(chrome.storage.onChanged.addListener)
        .mock.calls.at(-1)![0]
      set.mockImplementationOnce(async items => {
        await pending.promise
        stored = items[key]
        listener({ [key]: { newValue: stored } }, 'local')
      })
      const send = jest.mocked(chrome.runtime.sendMessage) as jest.Mock
      send.mockImplementation((message, reply) =>
        onMessageListener(message, {}, reply)
      )
      const first =
        mixed && channel === 'options'
          ? setStoredThemePreference('light', 20)
          : write(light)
      const stale = { preference: 'system', updatedAt: 15 }
      const second = !mixed
        ? write(stale)
        : channel === 'website'
          ? setStoredThemePreference('system', 15)
          : external(stale)
      await Promise.resolve()
      await Promise.resolve()
      expect(get).toHaveBeenCalledTimes(1)
      pending.resolve()
      expect(await first).toEqual(
        mixed && channel === 'options' ? light : success(light)
      )
      expect(await second).toEqual(
        !mixed
          ? success(light)
          : channel === 'website'
            ? light
            : { ok: true, record: light }
      )
      expect(stored).toEqual(light)
      expect(set).toHaveBeenCalledTimes(1)
      expect(changed).toHaveBeenCalledWith('light')
      off()
    }
  )

  it.each(['read', 'write'])('recovers after a failed %s', async failure => {
    const mock = failure === 'read' ? get : set
    mock.mockRejectedValueOnce(new Error('storage unavailable'))
    const failed = write(failure === 'read' ? explicit : light)
    const nextRead = deferred<Record<string, unknown>>()
    const failedRead = failure === 'read'
    if (failedRead) get.mockReturnValueOnce(nextRead.promise)
    else
      get
        .mockImplementationOnce(async () => ({ [key]: stored }))
        .mockReturnValueOnce(nextRead.promise)
    const queued = write(light)
    expect(await failed).toEqual(failureReply)
    expect(stored).toEqual(dark)
    expect(set).toHaveBeenCalledTimes(failure === 'read' ? 0 : 1)
    nextRead.resolve({ [key]: stored })
    expect(await queued).toEqual(success(light))
    expect(stored).toEqual(light)
  })
})

const mockSignedInWorker = () => {
  setClerkSession('clerk-session-jwt')
  ;(chrome.storage.local.remove as jest.Mock).mockResolvedValue(undefined)
  ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }])
  ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
  ;(global.fetch as jest.Mock) = jest.fn()
}

describe('worker session calls reach the selected adapter', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    mockSignedInWorker()
    ;(fetch as jest.Mock).mockResolvedValue(jsonResponse(200, {}))
  })

  it('creates the client and reads the subject through the adapter', async () => {
    const subject = jest.fn(() => 'user-a')
    createClient.mockResolvedValue({
      ...fakeSession('user-a', async () => 'clerk-session-jwt'),
      subject,
    })
    const result = await makeApiRequest('/api/me')
    expect(createClient).toHaveBeenCalled()
    expect(subject).toHaveBeenCalled()
    expect(result.success).toBe(true)
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:8090/api/me',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer clerk-session-jwt',
        }),
      })
    )
  })
})

function jsonResponse(
  status: number,
  body: unknown,
  ok = status < 400,
  headers: Record<string, string> = {}
) {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Unauthorized',
    headers: new Headers(headers),
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

// ADR-095: signed out means signed in before; a browser that never signed in
// reads anonymously instead.
const signedInBefore = () =>
  (chrome.storage.local.get as jest.Mock).mockResolvedValue({
    'enx-ever-signed-in': true,
  })

beforeEach(() => {
  __resetClerkClientCacheForTests()
  clerkUserId = 'user-a'
})

describe('background makeApiRequest / Clerk session token', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    mockSignedInWorker()
  })

  it('attaches the Clerk session token as a Bearer header', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { English: 'test' })
    )

    const result = await makeApiRequest('/api/translate?word=test')

    expect(result).toEqual({ success: true, data: { English: 'test' } })
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0]
    expect(requestInit.headers.Authorization).toBe('Bearer clerk-session-jwt')
  })

  it('sends nothing when Clerk confirms there is no session', async () => {
    setClerkSession(null)
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, {}))

    const result = await makeApiRequest('/api/me')

    expect(result).toMatchObject({ success: false, sessionExpired: true })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('refuses an account request from a browser that never signed in, with no fetch and no session-expired broadcast', async () => {
    setClerkSession(null)
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, {}))

    const result = await makeApiRequest('/api/me')

    expect(result).toEqual({
      success: false,
      error: 'Your session has expired. Please login again.',
      sessionExpired: true,
    })
    expect(global.fetch).not.toHaveBeenCalled()
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it('force-refreshes the token once on a 401, then reports session-expired when Clerk is signed out', async () => {
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    const result = await makeApiRequest('/api/translate?word=test')

    expect(result).toEqual({
      success: false,
      error: 'Your session has expired. Please login again.',
      sessionExpired: true,
    })
    // Only the cached token went out: the forced mint got none, and the
    // recheck found Clerk signed out.
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(getToken).toHaveBeenNthCalledWith(2, { forceRefresh: true })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ action: 'sessionExpired' })
    )
  })

  it('invalidates every tab after a confirmed session loss, even if one has no content script', async () => {
    ;(chrome.tabs.query as jest.Mock).mockImplementation(async query =>
      query.active ? [{ id: 1 }] : [{ id: 1 }, { id: 2 }, { id: 3 }]
    )
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(async id => {
      if (id === 2) throw new Error('Receiving end does not exist')
    })
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    expect(await makeApiRequest('/api/me')).toMatchObject({
      sessionExpired: true,
    })
    for (const id of [1, 2, 3]) {
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ action: 'sessionExpired' })
      )
    }
  })

  it('invalidates every tab when the popup reports a completed sign-out', async () => {
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 1 }, { id: 2 }])
    const result = await new Promise(resolve =>
      onMessageListener({ type: 'accountSignedOut' }, {}, resolve)
    )
    expect(result).toEqual({ success: true })
    for (const id of [1, 2]) {
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(id, {
        action: 'accountChanged',
      })
    }
  })

  it('invalidates a cached page when an API call observes a different account', async () => {
    __resetClerkClientCacheForTests()
    clerkUserId = 'user-a'
    ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
    ;(global.fetch as jest.Mock).mockImplementation(async () =>
      jsonResponse(200, {})
    )
    await makeApiRequest('/api/me')
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()

    clerkUserId = 'user-b'
    await makeApiRequest('/api/me')
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {
      action: 'accountChanged',
    })
    clerkUserId = 'user-a'
  })

  it('tells every tab a signed-in user signed out when the recheck after a 401 finds Clerk signed out', async () => {
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    await makeApiRequest('/api/me')

    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {
      action: 'sessionExpired',
      cause: 'signed-out',
    })
  })

  it('reports a signed-in user observed as signed out as a session loss, not an account change', async () => {
    ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(200, {}))
    await makeApiRequest('/api/me')
    setClerkSession(null)

    const result = await makeApiRequest('/api/me/review-words')

    expect(result).toMatchObject({ success: false, sessionExpired: true })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {
      action: 'sessionExpired',
      cause: 'signed-out',
    })
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(1, {
      action: 'accountChanged',
    })
  })

  it('classifies a request fenced by another request’s 401 as signed out, before the owner update finishes', async () => {
    ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(200, {}))
    await makeApiRequest('/api/me')
    expireOnForcedMint()

    let finishOther: (response: unknown) => void = () => {}
    let otherStarted: () => void = () => {}
    const otherFetching = new Promise<void>(resolve => {
      otherStarted = resolve
    })
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (!url.endsWith('/other')) return jsonResponse(401, {})
      otherStarted()
      return new Promise(resolve => {
        finishOther = resolve
      })
    })
    let finishOwnerWrite: () => void = () => {}
    ;(chrome.storage.session.set as jest.Mock).mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finishOwnerWrite = resolve
        })
    )

    const other = makeApiRequest('/other')
    await otherFetching
    const expiring = makeApiRequest('/expiring')
    await new Promise(resolve => setTimeout(resolve, 0))
    finishOther(jsonResponse(200, {}))
    expect(await other).toMatchObject({ success: false, sessionExpired: true })

    finishOwnerWrite()
    expect(await expiring).toMatchObject({
      success: false,
      sessionExpired: true,
    })
  })

  // #743: a sign-in rewrites Clerk's cookies several times in a row. The
  // debounce runs in tests too, so every test here moves the clock itself.
  describe('website session cookie changes', () => {
    // Each sign-in, sign-out or switch gives `__client_uat` a new value.
    let clientUat = 0
    const changeSessionCookie = (
      value = `uat-${++clientUat}`,
      removal: { removed: boolean; cause?: string } = { removed: false }
    ): Promise<void> =>
      onCookieChanged({
        cookie: {
          domain: 'clerk.localhost.test',
          name: '__client_uat',
          value,
        },
        ...removal,
      })
    const loads = () => createClient.mock.calls.length
    const holdNextFetch = () => {
      let finish: (response: unknown) => void = () => {}
      let started: () => void = () => {}
      const fetching = new Promise<void>(resolve => {
        started = resolve
      })
      ;(global.fetch as jest.Mock).mockImplementationOnce(() => {
        started()
        return new Promise(resolve => {
          finish = resolve
        })
      })
      return { fetching, finish: (response: unknown) => finish(response) }
    }
    const holdNextLoad = () => {
      let release: (client: AuthClient | PromiseLike<AuthClient>) => void =
        () => {}
      createClient.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = resolve
          })
      )
      return (client: AuthClient | PromiseLike<AuthClient>) => release(client)
    }

    beforeEach(() => {
      jest.useFakeTimers()
      ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
      ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(200, {}))
    })
    afterEach(() => jest.useRealTimers())

    it.each([
      ['switch', 'user-b', 'present', false, { action: 'accountChanged' }],
      ['refresh', 'user-a', 'present', true, undefined],
      [
        'sign-out',
        null,
        'absent',
        false,
        { action: 'sessionExpired', cause: 'signed-out' },
      ],
      ['unconfirmed', null, 'unconfirmed', true, undefined],
    ] as const)(
      'fences API requests after a cookie-independent %s notification',
      async (_, subject, classification, keepsReply, broadcast) => {
        await makeApiRequest('/api/me')
        const held = holdNextFetch()
        const previous = makeApiRequest('/api/me/review-words')
        await held.fetching
        createClient.mockResolvedValue({
          hasSession: () => subject !== null,
          subject: () => subject,
          classifySession: async () => classification,
          getToken: async () => (subject ? 'settled-jwt' : null),
        })
        const check = emitSessionChange()
        const request = makeApiRequest('/api/me')
        held.finish(jsonResponse(200, [['fox', 1]]))
        await check
        expect(await request).toMatchObject({ success: subject !== null })
        expect(await previous).toMatchObject({ success: keepsReply })
        if (subject) {
          expect(global.fetch).toHaveBeenLastCalledWith(
            expect.any(String),
            expect.objectContaining({
              headers: expect.objectContaining({
                Authorization: 'Bearer settled-jwt',
              }),
            })
          )
        }
        if (broadcast)
          expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, broadcast)
        else expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
      }
    )

    it.each(['resolved', 'rejected'])(
      'joins the newest cookie-independent observation when a superseded load is %s',
      async outcome => {
        await makeApiRequest('/api/me')
        const releaseFirst = holdNextLoad()
        const first = emitSessionChange()
        await Promise.resolve()
        const request = makeApiRequest('/api/me')
        await jest.advanceTimersByTimeAsync(0)
        const releaseLatest = holdNextLoad()
        const latest = emitSessionChange()
        releaseFirst(
          outcome === 'resolved'
            ? fakeSession('user-b', getToken)
            : Promise.reject(new Error('superseded load failed'))
        )
        await jest.advanceTimersByTimeAsync(0)
        expect(global.fetch).toHaveBeenCalledTimes(1)
        releaseLatest(fakeSession('user-c', async () => 'latest-jwt'))
        await Promise.all([first, latest])
        expect(await request).toMatchObject({ success: true })
        expect(global.fetch).toHaveBeenLastCalledWith(
          expect.any(String),
          expect.objectContaining({
            headers: expect.objectContaining({
              Authorization: 'Bearer latest-jwt',
            }),
          })
        )
        expect(chrome.storage.session.set).not.toHaveBeenCalledWith({
          'enx-account-session-owner': 'user-b',
        })
        expect(chrome.storage.session.set).toHaveBeenCalledWith({
          'enx-account-session-owner': 'user-c',
        })
      }
    )

    it('detects a website account switch from its session cookie without a page API request', async () => {
      await makeApiRequest('/api/me')
      ;(chrome.tabs.sendMessage as jest.Mock).mockClear()
      clerkUserId = 'user-b'
      const check = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      await check
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {
        action: 'accountChanged',
      })
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('keeps the review list when the same account refreshes its session cookie', async () => {
      await makeApiRequest('/api/me')
      const check = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      await check
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    })

    it.each([
      ['unrelated.test', '__client_uat', false, 'explicit'],
      ['clerk.localhost.test', 'preferences', false, 'explicit'],
      ['clerk.localhost.test', '__client_uat', true, 'overwrite'],
    ])(
      'ignores a cookie event for %s / %s / removed=%s / %s',
      async (domain, name, removed, cause) => {
        await onCookieChanged({ cookie: { domain, name }, removed, cause })
        await jest.advanceTimersByTimeAsync(2000)
        expect(createClient).not.toHaveBeenCalled()
        expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
      }
    )

    // The website's Clerk rewrites its cookies every second or so with the
    // values they already hold: a removal by an expired overwrite, then a set.
    it('loads nothing when a burst rewrites the session cookies with the values they had', async () => {
      await makeApiRequest('/api/me')
      let check = changeSessionCookie('uat-signed-in')
      await jest.advanceTimersByTimeAsync(1000)
      await check
      const loadsBefore = loads()

      for (let i = 0; i < 3; i++) {
        check = changeSessionCookie('uat-signed-in', {
          removed: true,
          cause: 'expired_overwrite',
        })
        const set = changeSessionCookie('uat-signed-in')
        await jest.advanceTimersByTimeAsync(1500)
        await Promise.all([check, set])
      }

      expect(loads()).toBe(loadsBefore)
      expect(await makeApiRequest('/api/me')).toEqual({
        success: true,
        data: {},
      })
      expect(loads()).toBe(loadsBefore)
    })

    it('answers a request right after a no-op rewrite pair without waiting for the timers', async () => {
      await makeApiRequest('/api/me')
      const check = changeSessionCookie('uat-signed-in')
      await jest.advanceTimersByTimeAsync(1000)
      await check
      const loadsBefore = loads()

      const removal = changeSessionCookie('uat-signed-in', {
        removed: true,
        cause: 'expired_overwrite',
      })
      const set = changeSessionCookie('uat-signed-in')
      const request = makeApiRequest('/api/me')
      await Promise.all([removal, set])

      expect(await request).toEqual({ success: true, data: {} })
      expect(loads()).toBe(loadsBefore)
    })

    it('settles the listener and a waiting request when the burst sync fails', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      createClient.mockRejectedValue(
        new Error('load failed')
      )
      const check = changeSessionCookie()
      const request = makeApiRequest('/api/me')
      await jest.advanceTimersByTimeAsync(1000)
      await expect(check).resolves.toBeUndefined()
      await request
      expect(errorSpy).toHaveBeenCalledWith(
        'Could not check changed account session:',
        expect.anything()
      )
      errorSpy.mockRestore()
    })

    it('rebuilds the client when a session cookie is removed and not set again', async () => {
      await makeApiRequest('/api/me')
      let check = changeSessionCookie('uat-signed-in')
      await jest.advanceTimersByTimeAsync(1000)
      await check
      const loadsBefore = loads()

      check = changeSessionCookie('uat-signed-in', {
        removed: true,
        cause: 'explicit',
      })
      await jest.advanceTimersByTimeAsync(1000)
      await check

      expect(loads()).toBe(loadsBefore + 1)
    })

    it('loads the client once, a second after a burst of changes goes quiet', async () => {
      const checks: Promise<void>[] = []
      for (let i = 0; i < 5; i++) {
        checks.push(changeSessionCookie())
        await jest.advanceTimersByTimeAsync(200)
      }
      // The last change came at 800 ms.
      await jest.advanceTimersByTimeAsync(799)
      expect(loads()).toBe(0)
      await jest.advanceTimersByTimeAsync(1)
      expect(loads()).toBe(1)
      await Promise.all(checks)
      expect(loads()).toBe(1)
    })

    it('starts the load 2 s after the first change while changes keep coming', async () => {
      const checks = [changeSessionCookie()]
      for (let i = 0; i < 3; i++) {
        await jest.advanceTimersByTimeAsync(500)
        checks.push(changeSessionCookie())
      }
      await jest.advanceTimersByTimeAsync(499)
      expect(loads()).toBe(0)
      await jest.advanceTimersByTimeAsync(1)
      expect(loads()).toBe(1)
      await Promise.all(checks)
    })

    it('spends one load plus the retries on a settled burst with no session', async () => {
      setClerkSession(null)
      const checks = [
        changeSessionCookie(),
        changeSessionCookie(),
        changeSessionCookie(),
      ]
      await jest.advanceTimersByTimeAsync(1000)
      await Promise.all(checks)
      expect(loads()).toBe(1 + SESSION_SYNC_RETRY_DELAYS_MS.length)
    })

    it('folds changes during an empty-session sync into one follow-up that answers its waiting callers', async () => {
      setClerkSession(null)
      const releaseFirst = holdNextLoad()
      const first = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      expect(loads()).toBe(1)

      const request = makeApiRequest('/api/me')
      const later = [
        changeSessionCookie(),
        changeSessionCookie(),
        changeSessionCookie(),
      ]
      await jest.advanceTimersByTimeAsync(2000)
      expect(loads()).toBe(1)
      releaseFirst(fakeSessionClient())
      await Promise.all([first, ...later])

      const cycle = 1 + SESSION_SYNC_RETRY_DELAYS_MS.length
      expect(loads()).toBeGreaterThan(1)
      expect(loads()).toBeLessThanOrEqual(2 * cycle)
      expect(await request).toMatchObject({
        success: false,
        sessionExpired: true,
      })
      expect(loads()).toBeLessThanOrEqual(2 * cycle)
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('holds a request made right after an account switch until the new account is loaded', async () => {
      await makeApiRequest('/api/me')
      ;(global.fetch as jest.Mock).mockClear()
      const loadsBefore = loads()
      clerkUserId = 'user-b'
      createClient.mockImplementation(async () =>
        fakeSession('user-b', async () => 'user-b-jwt')
      )

      const check = changeSessionCookie()
      const request = makeApiRequest('/api/me')
      await jest.advanceTimersByTimeAsync(999)
      expect(global.fetch).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1)
      await check

      expect(await request).toEqual({ success: true, data: {} })
      expect(loads()).toBe(loadsBefore + 1)
      expect(global.fetch).toHaveBeenCalledTimes(1)
      const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0]
      expect(requestInit.headers.Authorization).toBe('Bearer user-b-jwt')
    })

    it('loads once more after changes during a load, and keeps the newest website identity', async () => {
      await makeApiRequest('/api/me')
      const releaseFirst = holdNextLoad()
      createClient.mockResolvedValue(fakeSession('user-c', getToken))
      const loadsBefore = loads()
      const first = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      const later = [changeSessionCookie(), changeSessionCookie()]
      await jest.advanceTimersByTimeAsync(2000)
      expect(loads()).toBe(loadsBefore + 1)

      releaseFirst(fakeSession('user-b', getToken))
      await Promise.all([first, ...later])

      expect(loads()).toBe(loadsBefore + 2)
      expect(chrome.storage.session.set).not.toHaveBeenCalledWith({
        'enx-account-session-owner': 'user-b',
      })
      expect(chrome.storage.session.set).toHaveBeenLastCalledWith({
        'enx-account-session-owner': 'user-c',
      })
    })

    it('keeps a waiting API request alive when changes during a load resolve to the same account', async () => {
      await makeApiRequest('/api/me')
      const client = fakeSession('user-a', getToken)
      const releaseFirst = holdNextLoad()
      createClient.mockResolvedValue(client)
      const loadsBefore = loads()
      const first = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      const request = makeApiRequest('/api/me')
      const later = [changeSessionCookie(), changeSessionCookie()]

      releaseFirst(client)
      await Promise.all([first, ...later])

      expect(await request).toEqual({ success: true, data: {} })
      expect(loads()).toBe(loadsBefore + 2)
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    })

    it.each([
      ['discards', 'user-b', { success: false }],
      ['applies', 'user-a', { success: true, data: [['fox', 1]] }],
    ])(
      '%s an in-flight response released mid-debounce once the sync settles on %s',
      async (_, nextUser, expected) => {
        await makeApiRequest('/api/me')
        const held = holdNextFetch()
        const previous = makeApiRequest('/api/me/review-words')
        await held.fetching
        clerkUserId = nextUser
        const check = changeSessionCookie()
        held.finish(jsonResponse(200, [['fox', 1]]))
        let settled = false
        void previous.then(() => {
          settled = true
        })

        await jest.advanceTimersByTimeAsync(999)
        expect(settled).toBe(false)
        await jest.advanceTimersByTimeAsync(1)
        await check

        const result = await previous
        expect(result).toMatchObject(expected)
        expect(result.sessionExpired).toBeUndefined()
      }
    )

    it.each([200, 401])(
      'discards a late %s from the previous account without expiring the new account',
      async status => {
        await makeApiRequest('/api/me')
        ;(global.fetch as jest.Mock).mockClear()
        const held = holdNextFetch()
        const previous = makeApiRequest('/api/me/review-words')
        await held.fetching
        clerkUserId = 'user-b'
        const check = changeSessionCookie()
        await jest.advanceTimersByTimeAsync(1000)
        await check
        ;(chrome.tabs.sendMessage as jest.Mock).mockClear()
        held.finish(jsonResponse(status, [['fox', 1]]))
        const result = await previous
        // #236: a switch to another signed-in account is an ordinary failure,
        // never the signed-out state.
        expect(result).toMatchObject({ success: false })
        expect(result.sessionExpired).toBeUndefined()
        expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
        expect(global.fetch).toHaveBeenCalledTimes(1)
      }
    )

    // The body read is a second await after the first fence: an account
    // switch that lands while the body is read still discards the reply.
    it.each([
      ['401 text', 401],
      ['successful JSON', 200],
    ])(
      'discards a reply whose %s read straddles an account switch',
      async (_name, status) => {
        await makeApiRequest('/api/me')
        ;(global.fetch as jest.Mock).mockClear()
        let readBody: (value: unknown) => void = () => {}
        const body = new Promise<unknown>(resolve => {
          readBody = resolve
        })
        let reading: () => void = () => {}
        const startedReading = new Promise<void>(resolve => {
          reading = resolve
        })
        const response = {
          ...jsonResponse(status, { ok: true }),
          json: () => {
            reading()
            return body
          },
          text: () => {
            reading()
            return body as Promise<string>
          },
        }
        ;(global.fetch as jest.Mock).mockResolvedValueOnce(response)
        const pending = makeApiRequest('/api/me/review-words')
        await startedReading
        clerkUserId = 'user-b'
        const check = changeSessionCookie()
        await jest.advanceTimersByTimeAsync(1000)
        await check
        readBody(status === 401 ? 'token expired' : { ok: true })

        const result = await pending
        expect(result).toEqual({ success: false, error: ACCOUNT_CHANGED_MESSAGE })
        // No forced replay on the 401 path.
        expect(global.fetch).toHaveBeenCalledTimes(1)
      }
    )

    // The forced replay's 401 body read is a separate await from the first
    // 401's: a switch landing there must not surface as sessionUnverified.
    it('discards a forced replay whose 401 text read straddles an account switch', async () => {
      await makeApiRequest('/api/me')
      ;(global.fetch as jest.Mock).mockClear()
      let readBody: (value: string) => void = () => {}
      const body = new Promise<string>(resolve => {
        readBody = resolve
      })
      let reading: () => void = () => {}
      const startedReading = new Promise<void>(resolve => {
        reading = resolve
      })
      const replay = {
        ...jsonResponse(401, { error: 'still bad' }),
        text: () => {
          reading()
          return body
        },
      }
      ;(global.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse(401, { error: 'token expired' }))
        .mockResolvedValueOnce(replay)
      const pending = makeApiRequest('/api/me/review-words')
      await startedReading
      expect(global.fetch).toHaveBeenCalledTimes(2)
      clerkUserId = 'user-b'
      const check = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      await check
      readBody('invalid token')

      const result = await pending
      expect(result).toEqual({ success: false, error: ACCOUNT_CHANGED_MESSAGE })
      expect(global.fetch).toHaveBeenCalledTimes(2)
    })

    describe('UTC offset header', () => {
      let offsetSpy: jest.SpyInstance
      beforeEach(() => {
        // UTC+8 reports -480; the server expects +480.
        offsetSpy = jest
          .spyOn(Date.prototype, 'getTimezoneOffset')
          .mockReturnValue(-480)
      })
      afterEach(() => offsetSpy.mockRestore())

      it('sends the caller UTC offset in the server sign convention', async () => {
        await makeApiRequest('/api/me', { headers: { 'X-Custom': 'yes' } })
        const init = (global.fetch as jest.Mock).mock.calls.at(-1)[1]
        expect(init.headers['X-Enx-Tz-Offset']).toBe('480')
        expect(init.headers['X-Custom']).toBe('yes')
        expect(init.headers['Authorization']).toMatch(/^Bearer /)
      })

      it('lets a caller-supplied header override it', async () => {
        await makeApiRequest('/api/me', {
          headers: { 'X-Enx-Tz-Offset': '-300' },
        })
        const init = (global.fetch as jest.Mock).mock.calls.at(-1)[1]
        expect(init.headers['X-Enx-Tz-Offset']).toBe('-300')
      })
    })

    it('refreshes the worker heartbeat at entry', async () => {
      ;(chrome.storage.session.set as jest.Mock).mockClear()
      await makeApiRequest('/api/me')
      expect(chrome.storage.session.set).toHaveBeenCalledWith(
        expect.objectContaining({ 'enxSwLastAliveAt': expect.any(Number) })
      )
    })

    it('lets a sign-in after a session loss turn an old request into an ordinary failure', async () => {
      await makeApiRequest('/api/me')
      const held = holdNextFetch()
      const previous = makeApiRequest('/api/me/review-words')
      await held.fetching

      setClerkSession(null)
      let check = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      await check
      clerkUserId = 'user-b'
      setClerkSession('clerk-session-jwt')
      check = changeSessionCookie()
      await jest.advanceTimersByTimeAsync(1000)
      await check
      held.finish(jsonResponse(200, []))

      const result = await previous
      expect(result).toMatchObject({ success: false })
      expect(result.sessionExpired).toBeUndefined()
      expect(
        (chrome.tabs.sendMessage as jest.Mock).mock.calls.map(c => c[1])
      ).toEqual([
        { action: 'sessionExpired', cause: 'signed-out' },
        { action: 'accountChanged' },
      ])
    })
  })

  it('recovers when a 401 is fixed by a force-refreshed token', async () => {
    ;(global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse(401, { error: 'token expired' }))
      .mockResolvedValueOnce(jsonResponse(200, { English: 'ok' }))

    const result = await makeApiRequest('/api/translate?word=test')

    expect(result).toEqual({ success: true, data: { English: 'ok' } })
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(getToken).toHaveBeenNthCalledWith(2, { forceRefresh: true })
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it('propagates a non-401 error status (e.g. 402 insufficient credit)', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(402, {
        message: 'Insufficient credit. Please add credit or subscribe.',
      })
    )

    const result = await makeApiRequest('/api/translate/sentence', {
      method: 'POST',
    })

    expect(result).toEqual({
      success: false,
      error: 'Insufficient credit. Please add credit or subscribe.',
      status: 402,
    })
  })

  // ADR-060 Decision 4: callers tell the 429s apart by code, and wait
  // Retry-After before trying again.
  it("passes a 429's code and Retry-After through", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(
        429,
        {
          success: false,
          code: 'too_many_requests',
          message:
            'Too many requests. Please slow down and try again in a moment.',
        },
        false,
        { 'Retry-After': '2' }
      )
    )

    const result = await makeApiRequest('/api/translate?word=cat')

    expect(result).toEqual({
      success: false,
      error: 'Too many requests. Please slow down and try again in a moment.',
      status: 429,
      code: 'too_many_requests',
      retryAfterMs: 2000,
    })
  })

  describe('gateway 503 replay', () => {
    const kong503 = () =>
      jsonResponse(
        503,
        { message: 'failure to get a peer from the ring-balancer' },
        false
      )

    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    it('replays a request the gateway refused until enx-api is back', async () => {
      ;(global.fetch as jest.Mock)
        .mockResolvedValueOnce(kong503())
        .mockResolvedValueOnce(kong503())
        .mockResolvedValueOnce(jsonResponse(200, { chinese: '缺点' }))

      const pending = makeApiRequest('/api/translate/sentence', {
        method: 'POST',
      })
      await jest.advanceTimersByTimeAsync(0)
      expect(global.fetch).toHaveBeenCalledTimes(1)
      await jest.advanceTimersByTimeAsync(499)
      expect(global.fetch).toHaveBeenCalledTimes(1)
      await jest.advanceTimersByTimeAsync(1)
      expect(global.fetch).toHaveBeenCalledTimes(2)
      await jest.advanceTimersByTimeAsync(1499)
      expect(global.fetch).toHaveBeenCalledTimes(2)
      await jest.advanceTimersByTimeAsync(1)
      expect(global.fetch).toHaveBeenCalledTimes(3)

      expect(await pending).toEqual({
        success: true,
        data: { chinese: '缺点' },
      })
    })

    it('gives up after its retries with the readable message', async () => {
      ;(global.fetch as jest.Mock).mockResolvedValue(kong503())

      const pending = makeApiRequest('/api/translate/sentence', {
        method: 'POST',
      })
      await jest.runAllTimersAsync()

      expect(await pending).toEqual({
        success: false,
        error: 'Service temporarily unavailable. Please retry.',
        status: 503,
      })
      expect(global.fetch).toHaveBeenCalledTimes(3)
    })

    it.each([
      [
        'a 503 enx-api wrote itself',
        jsonResponse(
          503,
          { success: false, message: 'Dictionary unavailable' },
          false
        ),
      ],
      [
        'a gateway 502 (enx-api may have handled it)',
        jsonResponse(
          502,
          { message: 'An invalid response from upstream' },
          false
        ),
      ],
      [
        'a gateway 504 (enx-api may have handled it)',
        jsonResponse(
          504,
          { message: 'The upstream server is timing out' },
          false
        ),
      ],
    ])('does not replay %s', async (_name, response) => {
      ;(global.fetch as jest.Mock).mockResolvedValue(response)

      const pending = makeApiRequest('/api/translate/sentence', {
        method: 'POST',
      })
      await jest.runAllTimersAsync()
      await pending

      expect(global.fetch).toHaveBeenCalledTimes(1)
    })
  })

  // #133: an idempotent call opts in to retry, so a reply lost after enx-api
  // wrote (or an enx-api 5xx) doesn't drop the user's action.
  describe('retry option for idempotent calls', () => {
    beforeEach(() => {
      jest.useFakeTimers()
      // resetAllMocks() wipes the env mock's implementation too.
    })
    afterEach(() => jest.useRealTimers())

    const run = async (retry?: boolean) => {
      const pending = makeApiRequest(
        '/api/me/words/cat/known',
        { method: 'PUT' },
        retry === undefined ? undefined : { retry }
      )
      await jest.runAllTimersAsync()
      return pending
    }

    it('retries a network failure', async () => {
      ;(global.fetch as jest.Mock)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(jsonResponse(200, { Known: true }))

      expect(await run(true)).toEqual({
        success: true,
        data: { Known: true },
      })
      expect(global.fetch).toHaveBeenCalledTimes(2)
    })

    it.each([
      [
        'a 500 enx-api wrote',
        jsonResponse(500, { success: false, message: 'db locked' }, false),
      ],
      [
        'a gateway 504 (the write may have landed; replaying is safe)',
        jsonResponse(504, { message: 'upstream timed out' }, false),
      ],
    ])('retries %s', async (_name, failure) => {
      ;(global.fetch as jest.Mock)
        .mockResolvedValueOnce(failure)
        .mockResolvedValueOnce(jsonResponse(200, { Known: true }))

      expect(await run(true)).toEqual({
        success: true,
        data: { Known: true },
      })
      expect(global.fetch).toHaveBeenCalledTimes(2)
    })

    it.each([
      [
        'an enx-api 500',
        () =>
          Promise.resolve(
            jsonResponse(500, { success: false, message: 'db locked' }, false)
          ),
        { success: false, error: 'db locked', status: 500 },
      ],
      [
        'a gateway 503',
        () => Promise.resolve(jsonResponse(503, { message: 'no peer' }, false)),
        { success: false, error: SERVICE_UNAVAILABLE_MESSAGE, status: 503 },
      ],
      [
        'a network failure',
        () => Promise.reject(new TypeError('Failed to fetch')),
        { success: false, error: NETWORK_ERROR_MESSAGE, networkError: true },
      ],
    ])('gives up on %s after two retries', async (_name, reply, want) => {
      ;(global.fetch as jest.Mock).mockImplementation(reply)

      expect(await run(true)).toEqual(want)
      expect(global.fetch).toHaveBeenCalledTimes(3)
    })

    it('starts the next fetch before an error body to be retried is read', async () => {
      const first = jsonResponse(500, { success: false, message: 'x' }, false)
      const read = jest.fn(first.json)
      first.json = read
      ;(global.fetch as jest.Mock)
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(jsonResponse(200, {}))

      const pending = makeApiRequest(
        '/api/me/words/cat/known',
        { method: 'PUT' },
        { retry: true }
      )
      await jest.advanceTimersByTimeAsync(500)

      expect(global.fetch).toHaveBeenCalledTimes(2)
      expect(read).not.toHaveBeenCalled()
      expect(await pending).toEqual({ success: true, data: {} })
    })

    it('keeps both timed retries after a 401 replay', async () => {
      ;(global.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse(401, {}))
        .mockResolvedValueOnce(jsonResponse(500, { success: false }, false))
        .mockResolvedValueOnce(jsonResponse(500, { success: false }, false))
        .mockResolvedValueOnce(jsonResponse(200, { Known: true }))

      expect(await run(true)).toEqual({
        success: true,
        data: { Known: true },
      })
      expect(global.fetch).toHaveBeenCalledTimes(4)
    })

    it.each([
      ['malformed JSON', () => Promise.reject(new SyntaxError('bad'))],
      ['null', async () => null],
      ['a string', async () => 'oops'],
      ['a number', async () => 7],
    ])('reads %s as a missing body', async (_name, json) => {
      const response = jsonResponse(502, {}, false)
      response.json = json as typeof response.json
      ;(global.fetch as jest.Mock).mockResolvedValue(response)

      expect(await run(false)).toEqual({
        success: false,
        error: SERVICE_UNAVAILABLE_MESSAGE,
        status: 502,
      })
    })

    it('does not retry a 4xx answer', async () => {
      ;(global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse(404, { success: false, message: 'not found' }, false)
      )

      expect(await run(true)).toMatchObject({ success: false, status: 404 })
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        'an enx-api 500',
        () =>
          Promise.resolve(
            jsonResponse(500, { success: false, message: 'db locked' }, false)
          ),
      ],
      [
        'a network failure',
        () => Promise.reject(new TypeError('Failed to fetch')),
      ],
    ])('does not retry %s without the option', async (_name, reply) => {
      ;(global.fetch as jest.Mock).mockImplementation(reply)

      expect((await run()).success).toBe(false)
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })
  })

  it('retries getToken() when the session is present but the first mint blips', async () => {
    // The dev-instance JWT mint (Frontend API round-trip) can fail transiently
    // even with an active session -- retry rather than fall through to a 401.
    setClerkSession('eventual-jwt')
    getToken.mockReset()
    getToken
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce('eventual-jwt')
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { English: 'test' })
    )

    const result = await makeApiRequest('/api/translate?word=test')

    expect(result).toEqual({ success: true, data: { English: 'test' } })
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0]
    expect(requestInit.headers.Authorization).toBe('Bearer eventual-jwt')
    expect(getToken).toHaveBeenCalledTimes(2)
  })

  it('retries once with a fresh Clerk client when the cached session comes back empty', async () => {
    // Simulates a service worker cold-start racing the dev-instance JWT
    // relay (ADR-015): the cached client's session reads empty, but a fresh
    // client -- the mitigation's retry -- picks up the now-synced session.
    setClerkSession(null)
    const callsBefore = createClient.mock.calls.length
    createClient.mockImplementationOnce(async () =>
      fakeSession(null, async () => 'recovered-jwt')
    )
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { English: 'test' })
    )

    const result = await makeApiRequest('/api/translate?word=test')

    expect(result).toEqual({ success: true, data: { English: 'test' } })
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0]
    expect(requestInit.headers.Authorization).toBe('Bearer recovered-jwt')
    expect(createClient.mock.calls.length).toBe(
      callsBefore + 1
    )
  })

  it('collapses parallel lookups after a cold start onto one session re-sync (#15)', async () => {
    // A page load fires several lookups at once into a just-woken worker
    // whose first Clerk client has no session yet. They must share one
    // rebuild instead of each nulling and rebuilding the client.
    __resetClerkClientCacheForTests()
    let created = 0
    createClient.mockImplementation(async () => {
      created++
      return created === 1
        ? fakeSessionClient(() => null)
        : fakeSession(null, async () => 'recovered-jwt')
    })
    ;(global.fetch as jest.Mock).mockImplementation(async () =>
      jsonResponse(200, { English: 'test' })
    )

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        makeApiRequest(`/api/translate?word=w${i}`)
      )
    )

    expect(results.every(r => r.success)).toBe(true)
    for (const [, requestInit] of (global.fetch as jest.Mock).mock.calls) {
      expect(requestInit.headers.Authorization).toBe('Bearer recovered-jwt')
    }
    expect(created).toBe(2)
  })

  it('starts a fresh re-sync for a call made after a failed one settled', async () => {
    // The shared re-sync must not pin "signed out" forever: once it settles,
    // the next call gets its own attempt (e.g. the user signed in meanwhile).
    __resetClerkClientCacheForTests()
    signedInBefore()
    let signedIn = false
    const laterSession = { getToken: jest.fn(async () => 'later-jwt') }
    // No user id either way, so the sign-in is not an account switch.
    createClient.mockImplementation(async () => {
      const session = signedIn ? laterSession : null
      return fakeSessionClient(() => session, () => null)
    })
    ;(global.fetch as jest.Mock).mockImplementation(async () =>
      jsonResponse(200, {})
    )
    expect(await makeApiRequest('/api/me')).toMatchObject({
      sessionExpired: true,
    })

    signedIn = true
    await makeApiRequest('/api/me')

    expect(global.fetch).toHaveBeenCalledTimes(1)
    const [, requestInit] = (global.fetch as jest.Mock).mock.calls[0]
    expect(requestInit.headers.Authorization).toBe('Bearer later-jwt')
  })

  it('reports a real session expiry when the retried client is also empty', async () => {
    setClerkSession(null)
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, {}))

    const result = await makeApiRequest('/api/me')

    expect(result).toMatchObject({ success: false, sessionExpired: true })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

// #133: Mark Known always means "set to known", so it sends the idempotent
// PUT and may retry it.
describe('background onMessage / markKnown', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    jest.useFakeTimers()
    setClerkSession('clerk-session-jwt')
    ;(global.fetch as jest.Mock) = jest.fn()
  })
  afterEach(() => jest.useRealTimers())

  const markKnown = async (word: string) => {
    const pending = new Promise(resolve => {
      onMessageListener({ type: 'markKnown', word }, {}, resolve)
    })
    await jest.runAllTimersAsync()
    return pending
  }

  it('sends PUT /api/me/words/:english/known with the word path-encoded', async () => {
    const state = { English: "don't", LoadCount: 2, Known: true }
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, state))

    expect(await markKnown(" don't ")).toEqual({ success: true, ecp: state })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe("http://localhost:8090/api/me/words/don't/known")
    expect(init.method).toBe('PUT')
  })

  it('retries when the reply is lost', async () => {
    const state = { English: 'cat', LoadCount: 0, Known: true }
    ;(global.fetch as jest.Mock)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, state))

    expect(await markKnown('cat')).toEqual({ success: true, ecp: state })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })
})

// ADR-059 Decision 3: the lookup GET only reads, so it may retry; the POST
// that adds to the query count is not idempotent and never retries.
describe('background onMessage / lookups and the query count', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    jest.useFakeTimers()
    setClerkSession('clerk-session-jwt')
    ;(global.fetch as jest.Mock) = jest.fn()
  })
  afterEach(() => jest.useRealTimers())

  const send = async (message: object) => {
    const pending = new Promise(resolve => {
      onMessageListener(message, {}, resolve)
    })
    await jest.runAllTimersAsync()
    return pending
  }

  const found = [
    {
      Word: 'cat',
      Status: 'found',
      Id: 'w1',
      English: 'cat',
      Chinese: 'n. 猫',
    },
  ]
  const requests = () =>
    (global.fetch as jest.Mock).mock.calls.map(([url, init]) => [
      init.method,
      url.replace('http://localhost:8090', ''),
    ])

  it('retries a lookup whose reply was lost', async () => {
    ;(global.fetch as jest.Mock)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, found))

    expect(await send({ type: 'getOneWord', word: 'cat' })).toMatchObject({
      success: true,
      ecp: { Id: 'w1', Chinese: 'n. 猫' },
    })
    expect(requests()).toEqual([
      ['QUERY', '/api/dictionary/entries'],
      ['QUERY', '/api/dictionary/entries'],
    ])
  })

  it('spends the QUERY retries before falling back to one retried POST', async () => {
    ;(global.fetch as jest.Mock)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(200, found))

    expect(await send({ type: 'getOneWord', word: 'cat' })).toMatchObject({
      success: true,
      ecp: { Id: 'w1' },
    })
    expect(requests()).toEqual([
      ['QUERY', '/api/dictionary/entries'],
      ['QUERY', '/api/dictionary/entries'],
      ['QUERY', '/api/dictionary/entries'],
      ['POST', '/api/dictionary/entries/query'],
      ['POST', '/api/dictionary/entries/query'],
    ])
  })

  it('retries a QUERY answered 501 as a 5xx before falling back to POST', async () => {
    ;(global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse(501, {}))
      .mockResolvedValueOnce(jsonResponse(501, {}))
      .mockResolvedValueOnce(jsonResponse(501, {}))
      .mockResolvedValueOnce(jsonResponse(200, found))

    await send({ type: 'getOneWord', word: 'cat' })
    expect(requests().map(([method]) => method)).toEqual([
      'QUERY',
      'QUERY',
      'QUERY',
      'POST',
    ])
  })

  it("passes a lookup 429's code through to the caller", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(
        429,
        { code: 'too_many_requests', message: 'Too many requests.' },
        false,
        { 'Retry-After': '1' }
      )
    )

    expect(await send({ type: 'getOneWord', word: 'cat' })).toEqual({
      success: false,
      error: 'Too many requests.',
      status: 429,
      code: 'too_many_requests',
    })
  })

  it('records a lookup with POST /api/me/word-lookups and the word id', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { queryCount: 3, known: false })
    )

    await send({ type: 'recordWordLookup', wordId: 'w1' })

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe('http://localhost:8090/api/me/word-lookups')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ wordId: 'w1' })
  })

  it.each([
    [
      'a network failure',
      () => Promise.reject(new TypeError('Failed to fetch')),
    ],
    ['a 500', () => Promise.resolve(jsonResponse(500, {}))],
    // ADR-060 Decision 4: not even after waiting Retry-After.
    [
      'a rate-limit 429',
      () =>
        Promise.resolve(
          jsonResponse(429, { code: 'too_many_requests' }, false, {
            'Retry-After': '1',
          })
        ),
    ],
  ])('does not retry recording a lookup after %s', async (_name, reply) => {
    ;(global.fetch as jest.Mock).mockImplementation(reply)

    await send({ type: 'recordWordLookup', wordId: 'w1' })

    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('background onMessage / validateSession', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    mockSignedInWorker()
  })

  it('routes a popup session check through makeApiRequest and returns /api/me', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, {
        id: '1',
        name: 'Test User',
        email: 'test@example.com',
        status: 'active',
      })
    )

    const response = await new Promise(resolve => {
      const keepChannelOpen = listener({ type: 'validateSession' }, {}, resolve)
      expect(keepChannelOpen).toBe(true)
    })

    expect(response).toEqual({
      success: true,
      data: {
        id: '1',
        name: 'Test User',
        email: 'test@example.com',
        status: 'active',
      },
    })
  })

  it('reports session-expired on a 401', async () => {
    // Persistent 401 so both the initial and the force-refresh retry see it.
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    const response = await new Promise(resolve => {
      listener({ type: 'validateSession' }, {}, resolve)
    })

    expect(response).toEqual({
      success: false,
      error: 'Your session has expired. Please login again.',
      sessionExpired: true,
    })
  })
})

// ADR-044: server-side preferences. The options page can't hold the session
// token, so it asks the background to call /api/me/preferences.
const callWorker = (request: unknown, sender = {}) =>
  new Promise(resolve => {
    expect(onMessageListener(request, sender, resolve)).toBe(true)
  })

describe('background onMessage / getPreferences and updatePreferences (ADR-044)', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    mockSignedInWorker()
  })

  const prefs = (effective: boolean) => ({
    aiWordFallback: { value: null, effective, editable: true },
    aiWordFallbackNoticeAck: { value: null, effective: false, editable: true },
  })

  const holdPreferenceResponse = () => {
    const first = deferred<ReturnType<typeof jsonResponse>>()
    const started = deferred<void>()
    const request = fetch as jest.Mock
    request.mockImplementationOnce(() => {
      started.resolve()
      return first.promise
    }).mockResolvedValue(jsonResponse(200, prefs(true)))
    return { first, started, request }
  }

  it('shares overlapping reads but orders a read after a queued save', async () => {
    const { first, started, request } = holdPreferenceResponse()
    const read = callWorker({ type: 'getPreferences' }, { tab: { id: 1 } })
    await started.promise
    const shared = callWorker({ type: 'getPreferences' }, { tab: { id: 2 } })
    const save = callWorker({ type: 'updatePreferences', changes: { aiWordFallback: true } })
    const after = callWorker({ type: 'getPreferences' })
    first.resolve(jsonResponse(200, prefs(false)))
    expect(await read).toMatchObject({ success: true, data: prefs(false) })
    expect(await shared).toEqual(await read)
    expect(await save).toMatchObject({ success: true, data: prefs(true) })
    expect(await after).toEqual(await save)
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual([undefined, 'PUT', undefined])
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-server-preferences-cache': { owner: clerkUserId, data: prefs(true) },
    })
  })

  it('refreshes mounted Options once behind a held read from another tab', async () => {
    const request = jest.mocked(fetch)
    request.mockResolvedValue(jsonResponse(200, prefs(false)))
    jest.mocked(chrome.storage.local.get).mockResolvedValue({})
    jest.mocked(chrome.runtime.sendMessage).mockImplementation((message, reply) => {
      onMessageListener(message, {}, reply as (response: unknown) => void)
    })
    render(createElement(Options))
    const checkbox = await screen.findByTestId('ai-word-fallback-toggle')
    expect(checkbox).not.toBeChecked()

    request.mockClear()
    const { first, started } = holdPreferenceResponse()
    const article = callWorker({ type: 'getPreferences' }, { tab: { id: 1 } })
    await started.promise
    // The held response captured the old value before Settings saved on the website.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => {
      first.resolve(jsonResponse(200, prefs(false)))
      await article
    })
    expect(checkbox).toBeChecked()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['sign-out', 'replacement'])('fences a pending read and queued save on %s', async transition => {
    const { first, started } = holdPreferenceResponse()
    const read = callWorker({ type: 'getPreferences' }, { tab: { id: 1 } })
    await started.promise
    const save = callWorker({ type: 'updatePreferences', changes: { aiWordFallback: true } })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(1)
    if (transition === 'replacement') {
      clerkUserId = 'user-b'
      await callWorker({ type: 'learningAccess' })
    } else {
      await callWorker({ type: 'accountSignedOut' })
    }
    first.resolve(jsonResponse(200, prefs(false)))
    expect(await read).toMatchObject({ success: false })
    expect(await save).toMatchObject({ success: false })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(chrome.storage.local.set).not.toHaveBeenCalledWith(expect.objectContaining({
      'enx-server-preferences-cache': expect.anything(),
    }))
    clerkUserId = 'user-a'
  })

  it.each(['sign-out', 'replacement'])('discards a storage publication delayed through %s', async transition => {
    const key = 'enx-server-preferences-cache'
    const started = deferred<void>()
    const held = deferred<void>()
    const stored: Record<string, unknown> = {
      [key]: { owner: clerkUserId, data: prefs(false) },
    }
    jest.mocked(chrome.storage.local.get).mockImplementation(async () => stored)
    jest.mocked(chrome.storage.local.set).mockImplementation(async items => {
      if (key in items) {
        started.resolve()
        await held.promise
      }
      Object.assign(stored, items)
    })
    jest.mocked(chrome.storage.local.remove).mockImplementation(async () => {
      delete stored[key]
    })
    jest.mocked(fetch).mockResolvedValue(jsonResponse(200, prefs(true)) as Response)
    const read = callWorker({ type: 'getPreferences' })
    await started.promise
    const ownershipSent = deferred<void>()
    const deliverOwnership = deferred<void>()
    let ownershipResponses = 0
    ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(async (message, callback) => {
      if (message.type === 'learningAccess') {
        const response = await callWorker(message)
        expect(response).toMatchObject({ access: 'signed-in', subject: clerkUserId })
        if (++ownershipResponses === 2) ownershipSent.resolve()
        await deliverOwnership.promise
        callback(response)
      } else {
        for (const [listener] of jest.mocked(chrome.runtime.onMessage.addListener).mock.calls) {
          listener(message, {}, () => {})
        }
      }
    })
    const changed = jest.fn()
    const stopWatching = watchCachedPreferences(changed)
    const [storageListener] = jest.mocked(chrome.storage.onChanged.addListener).mock.calls.at(-1)!
    storageListener({ [key]: { newValue: stored[key] } }, 'local')
    const cached = readCachedPreferences()
    await ownershipSent.promise
    const ownerWriteStarted = deferred<void>()
    const ownerWriteHeld = deferred<void>()
    jest.mocked(chrome.storage.session.set).mockImplementation(async items => {
      if ('enx-account-session-owner' in items) {
        ownerWriteStarted.resolve()
        await ownerWriteHeld.promise
      }
    })
    if (transition === 'replacement') clerkUserId = 'user-b'
    let transitioned = false
    const invalidate = callWorker({ type: transition === 'replacement' ? 'learningAccess' : 'accountSignedOut' }).then(() => {
      transitioned = true
    })
    await ownerWriteStarted.promise
    deliverOwnership.resolve()
    const cachedDuringCleanup = await cached
    await new Promise(resolve => setTimeout(resolve, 0))
    const uiDuringOwnerWrite = changed.mock.calls.at(-1)?.[0]
    ownerWriteHeld.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
    const transitionedBeforeCleanup = transitioned
    held.resolve()
    await invalidate
    expect(await read).toMatchObject({ success: false })
    expect(transitionedBeforeCleanup).toBe(false)
    expect(stored[key]).toBeUndefined()
    expect(cachedDuringCleanup).toBeNull()
    expect(uiDuringOwnerWrite).toBeNull()
    stopWatching()
    if (transition === 'replacement') {
      const newPreferences = { ...prefs(true), sentenceSpanPairs: { value: false, effective: false, editable: true } }
      jest.mocked(fetch).mockResolvedValueOnce(jsonResponse(200, newPreferences) as Response)
      expect(await callWorker({ type: 'getPreferences' })).toMatchObject({ success: true, data: newPreferences })
      expect(stored[key]).toEqual({ owner: 'user-b', data: newPreferences })
    }
    clerkUserId = 'user-a'
  })

  it('serializes concurrent writes and leaves the latest confirmed snapshot', async () => {
    const { first, started, request } = holdPreferenceResponse()
    const save = (effective: boolean) => callWorker({ type: 'updatePreferences', changes: { aiWordFallback: effective } })
    const earlier = save(false)
    await started.promise
    const later = save(true)
    await Promise.resolve()
    expect(fetch).toHaveBeenCalledTimes(1)
    first.resolve(jsonResponse(200, prefs(false)))
    expect(await earlier).toMatchObject({ data: prefs(false) })
    expect(await later).toMatchObject({ data: prefs(true) })
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { aiWordFallback: false }, { aiWordFallback: true },
    ])
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-server-preferences-cache': { owner: clerkUserId, data: prefs(true) },
    })
  })

  it('getPreferences reads GET /api/me/preferences with the session token', async () => {
    const prefs = {
      aiWordFallback: { value: null, effective: true, editable: true },
    }
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, prefs))

    const response = await callWorker({ type: 'getPreferences' })

    expect(response).toEqual({ success: true, data: prefs })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe('http://localhost:8090/api/me/preferences')
    expect(init.method).toBeUndefined()
    expect(init.headers.Authorization).toBe('Bearer clerk-session-jwt')
  })

  it('updatePreferences sends the partial change as a PUT body', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, {}))

    await callWorker({
      type: 'updatePreferences',
      changes: { aiWordFallback: false, aiWordFallbackNoticeAck: null },
    })

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe('http://localhost:8090/api/me/preferences')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({
      aiWordFallback: false,
      aiWordFallbackNoticeAck: null,
    })
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['an array', [true]],
    ['a string', 'aiWordFallback'],
  ])(
    'updatePreferences refuses %s changes without calling the API',
    async (_name, changes) => {
      const response = await callWorker({ type: 'updatePreferences', changes })

      expect(response).toMatchObject({ success: false })
      expect(global.fetch).not.toHaveBeenCalled()
    }
  )

  it('passes a 403 through with the server message and status', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(403, { message: 'Not entitled' }, false)
    )

    const response = await callWorker({
      type: 'updatePreferences',
      changes: { aiWordFallback: true },
    })

    expect(response).toEqual({
      success: false,
      error: 'Not entitled',
      status: 403,
    })
  })

  it('reports session expiry on a 401', async () => {
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    const response = await callWorker({ type: 'getPreferences' })

    expect(response).toMatchObject({ success: false, sessionExpired: true })
  })
})

// ADR-045: the AI word fallback's second request.
describe('background onMessage / defineWordWithAI (ADR-045)', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    mockSignedInWorker()
  })

  it('POSTs only the word to /api/dictionary/ai-word', async () => {
    const body = { found: true, word: { English: 'rizzler' } }
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, body))

    const response = await callWorker({
      type: 'defineWordWithAI',
      word: '  rizzler  ',
      // Anything else a caller adds must never be forwarded.
      sentence: 'He is a total rizzler.',
    })

    expect(response).toEqual({ success: true, data: body })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toBe('http://localhost:8090/api/dictionary/ai-word')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ word: 'rizzler' })
    expect(init.headers.Authorization).toBe('Bearer clerk-session-jwt')
  })

  it('forwards a request explanationLanguage and ignores an unknown one (#1753)', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      jsonResponse(200, { found: false })
    )
    await callWorker({ type: 'defineWordWithAI', word: 'rizzler', explanationLanguage: 'en' })
    await callWorker({ type: 'defineWordWithAI', word: 'rizzler', explanationLanguage: 'fr' })
    const bodies = (global.fetch as jest.Mock).mock.calls.map(([, init]) =>
      JSON.parse(init.body)
    )
    expect(bodies).toEqual([
      { word: 'rizzler', explanationLanguage: 'en' },
      { word: 'rizzler' },
    ])
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['a number', 42],
    ['an object', { word: 'rizzler' }],
  ])('refuses %s word without calling the API', async (_name, word) => {
    const response = await callWorker({ type: 'defineWordWithAI', word })

    expect(response).toMatchObject({ success: false })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each([
    [402, 'Insufficient credit'],
    [403, 'Not entitled'],
    [429, 'Too many AI lookups'],
    [502, 'AI lookup failed'],
  ])('passes a %i through with its status', async (status, message) => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(status, { success: false, message }, false)
    )

    const response = await callWorker({ type: 'defineWordWithAI', word: 'rizzler' })

    expect(response).toEqual({ success: false, error: message, status })
  })

  it.each([
    [
      'Kong with no healthy upstream',
      503,
      { message: 'failure to get a peer from the ring-balancer' },
    ],
    ['an HTML gateway page', 502, '<html>Bad Gateway</html>'],
    [
      'a gateway timeout',
      504,
      { message: 'The upstream server is timing out' },
    ],
  ])(
    'replaces the raw text of %s with a readable message',
    async (_name, status, body) => {
      const response = jsonResponse(status, body, false)
      if (typeof body === 'string') {
        response.json = async () => {
          throw new SyntaxError('Unexpected token <')
        }
      }
      ;(global.fetch as jest.Mock).mockResolvedValue(response)
      jest.useFakeTimers()
      try {
        const pending = callWorker({ type: 'defineWordWithAI', word: 'rizzler' })
        await jest.runAllTimersAsync()

        expect(await pending).toEqual({
          success: false,
          error: 'Service temporarily unavailable. Please retry.',
          status,
        })
      } finally {
        jest.useRealTimers()
      }
    }
  )

  it('reports session expiry on a 401', async () => {
    expireOnForcedMint()
    ;(global.fetch as jest.Mock).mockResolvedValue(jsonResponse(401, {}))

    const response = await callWorker({ type: 'defineWordWithAI', word: 'rizzler' })

    expect(response).toMatchObject({ success: false, sessionExpired: true })
  })
})

// ADR-020: the popup delegates opening the web sign-in tab to the background
// (the popup is destroyed the moment chrome.tabs.create steals focus).
describe('background onMessage / openWebSignIn (ADR-020)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 42, windowId: 7 },
    ])
    ;(chrome.tabs.create as jest.Mock).mockResolvedValue({ id: 99 })
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('opens the sign-in tab with the extension marker and the return redirect', async () => {
    const response = await send({ action: 'openWebSignIn' })

    expect(response).toEqual({ success: true })
    const [{ url }] = (chrome.tabs.create as jest.Mock).mock.calls[0]
    expect(url).toContain('http://localhost:3000/sign-in')
    expect(url).toContain('src=extension')
    expect(url).toContain(
      `redirect_url=${encodeURIComponent('/extension/connected')}`
    )
  })

  it('records the tab the user came from for the return trip', async () => {
    await send({ action: 'openWebSignIn' })

    expect(chrome.storage.session.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'enx-signin-return': expect.objectContaining({
          originTabId: 42,
          originWindowId: 7,
          loginTabId: 99,
        }),
      })
    )
  })

  it('still opens the sign-in tab when there is no identifiable origin tab', async () => {
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([])

    const response = await send({ action: 'openWebSignIn' })

    expect(response).toEqual({ success: true })
    expect(chrome.tabs.create).toHaveBeenCalled()
    expect(chrome.storage.session.set).not.toHaveBeenCalled()
  })
})

// ADR-008: the phrase-in-context lookup reuses the 'openSentencePanel'
// message/handler, just with an extra `phrase` field threaded through to
// PendingSentenceContext. ADR-050: the context is stored under the sending
// tab's own key, and the panel opened is that tab's own panel.
describe('background onMessage / openSentencePanel phrase passthrough (ADR-008)', () => {
  const listener = onMessageListener

  const pendingWrites = (): PendingSentenceContext[] =>
    (chrome.storage.session.set as jest.Mock).mock.calls
      .map(([data]) => data['enx-pending-sentence:7'])
      .filter(Boolean)

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.sidePanel.setOptions as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.sidePanel.open as jest.Mock).mockResolvedValue(undefined)
  })

  it('threads request.phrase into the stored PendingSentenceContext', async () => {
    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: '',
          phrase: 'hunt down emails',
          sentence: 'I had to hunt down emails and draft outreach.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(chrome.storage.session.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'enx-pending-sentence:7': expect.objectContaining({
          word: '',
          phrase: 'hunt down emails',
          sentence: 'I had to hunt down emails and draft outreach.',
          eventId: expect.any(String),
        }),
      })
    )
  })

  it('keeps the popover’s explanationLanguage on the pending event (ADR-146 Decision 3)', async () => {
    await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'dog',
          sentence: 'The dog barks.',
          explanationLanguage: 'zh-Hans',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(chrome.storage.session.set).toHaveBeenCalledWith({
      'enx-pending-sentence:7': expect.objectContaining({
        explanationLanguage: 'zh-Hans',
      }),
    })
  })

  const locateSentence = 'Cats are great pets.'
  const locatePanelUrl = 'chrome-extension://test/sidepanel.html'
  const owningWindow = (
    activeId: number,
    extra?: { splitViewId?: number }
  ) => [
    {
      id: 7,
      windowId: 1,
      active: activeId === 7,
      ...(extra?.splitViewId === undefined
        ? {}
        : { splitViewId: extra.splitViewId }),
    },
    {
      id: activeId === 7 ? 8 : activeId,
      windowId: 1,
      active: activeId !== 7,
      ...(extra?.splitViewId === undefined
        ? {}
        : { splitViewId: extra.splitViewId }),
    },
  ]

  const sendLocate = (
    source: Partial<NonNullable<PendingSentenceContext['source']>>,
    sender: { tab?: { id: number } } = {}
  ) =>
    new Promise(resolve =>
      listener(
        { type: 'locateSentence', source, sentence: locateSentence },
        { url: `${locatePanelUrl}?tabId=7`, ...sender },
        resolve
      )
    )

  const arrangeLocate = (
    query:
      | ReadonlyArray<{ id: number; windowId: number; active: boolean }>
      | Error
  ) => {
    const source = sentenceSource(locateSentence)
    const send = chrome.tabs.sendMessage as jest.Mock
    send.mockResolvedValue({ success: true })
    const tabs = chrome.tabs.query as jest.Mock
    if (query instanceof Error) tabs.mockRejectedValue(query)
    else tabs.mockResolvedValue(query)
    ;(chrome.runtime.getURL as jest.Mock).mockReturnValue(locatePanelUrl)
    return { source, send }
  }

  it.each([
    'matching',
    'split view',
    'other active tab',
    'other window',
    'missing document',
    'missing frame',
    'disabled document',
    'other tab',
    'other owner',
    'missing owner',
    'stale document',
  ])('locates only the owning source: %s', async scenario => {
    const source: Partial<NonNullable<PendingSentenceContext['source']>> =
      sentenceSource(locateSentence)
    if (scenario === 'other tab') source.tabId = 8
    if (scenario === 'other owner') source.owner = 'user-b'
    if (scenario === 'missing owner') delete source.owner
    if (scenario === 'missing document') delete source.documentId
    if (scenario === 'missing frame') delete source.frameId
    const send = chrome.tabs.sendMessage as jest.Mock
    send.mockResolvedValue({ success: scenario !== 'disabled document' })
    const tabs =
      scenario === 'split view'
        ? owningWindow(8, { splitViewId: 4 })
        : scenario === 'other active tab'
          ? owningWindow(9)
          : scenario === 'other window'
            ? [
                { id: 7, windowId: 1, active: false },
                { id: 8, windowId: 2, active: true },
              ]
            : owningWindow(7)
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue(tabs)
    if (scenario === 'stale document')
      send.mockRejectedValueOnce(new Error('No document'))
    ;(chrome.runtime.getURL as jest.Mock).mockReturnValue(locatePanelUrl)
    // Native side panel senders have no tab. Split view is the partner
    // active while the owning tab is not.
    const reply = await sendLocate(source)
    expect(reply).toEqual({
      success: ['matching', 'split view'].includes(scenario),
    })
    if (
      [
        'matching',
        'split view',
        'stale document',
        'disabled document',
      ].includes(scenario)
    ) {
      expect(send).toHaveBeenCalledWith(
        7,
        {
          action: 'locateSentence',
          source: expect.objectContaining({
            owner: 'user-a',
            anchor: source.anchor,
          }),
        },
        { documentId: source.documentId, frameId: source.frameId }
      )
    } else expect(send).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'active',
      tabs: [
        { id: 7, windowId: 1, active: false },
        { id: 99, windowId: 1, active: true },
      ],
      success: true,
    },
    {
      label: 'not active',
      tabs: [
        { id: 7, windowId: 1, active: false },
        { id: 99, windowId: 1, active: false },
        { id: 3, windowId: 1, active: true },
      ],
      success: false,
    },
  ])(
    'extension-tab harness when its tab is $label',
    async ({ tabs, success }) => {
      const { source, send } = arrangeLocate(tabs)
      await expect(sendLocate(source, { tab: { id: 99 } })).resolves.toEqual({
        success,
      })
      if (success) {
        expect(send).toHaveBeenCalledWith(
          7,
          expect.objectContaining({ action: 'locateSentence' }),
          { documentId: source.documentId, frameId: source.frameId }
        )
      } else expect(send).not.toHaveBeenCalled()
    }
  )

  it.each(['query error', 'missing tab'])(
    'rejects Locate when the owning window cannot be read: %s',
    async scenario => {
      const { source, send } = arrangeLocate(
        scenario === 'query error'
          ? new Error('tabs')
          : [{ id: 9, windowId: 1, active: true }]
      )
      await expect(sendLocate(source)).resolves.toEqual({ success: false })
      expect(send).not.toHaveBeenCalled()
    }
  )

  it('rejects Locate when the account changes while the tab query is in flight', async () => {
    const source = sentenceSource(locateSentence)
    const send = chrome.tabs.sendMessage as jest.Mock
    let queries = 0
    const queried = deferred<
      Array<{ id: number; windowId: number; active: boolean }>
    >()
    ;(chrome.tabs.query as jest.Mock).mockImplementation(() => {
      queries += 1
      return queries === 1 ? queried.promise : Promise.resolve(owningWindow(7))
    })
    ;(chrome.runtime.getURL as jest.Mock).mockReturnValue(locatePanelUrl)
    const reply = sendLocate(source)
    try {
      for (let i = 0; queries < 1 && i < 50; i++) {
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      expect(queries).toBeGreaterThanOrEqual(1)
      await new Promise(resolve =>
        listener({ type: 'accountSignedOut' }, {}, resolve)
      )
      queried.resolve(owningWindow(7))
      await expect(reply).resolves.toEqual({ success: false })
      expect(send).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'locateSentence' }),
        expect.anything()
      )
    } finally {
      queried.resolve(owningWindow(7))
      __resetClerkClientCacheForTests()
      setClerkSession('clerk-session-jwt')
    }
  })

  it('rejects Locate when the account changes while the content reply is in flight', async () => {
    const source = sentenceSource(locateSentence)
    const content = deferred<{ success: boolean }>()
    const started = deferred<void>()
    const send = chrome.tabs.sendMessage as jest.Mock
    send.mockImplementation((_tabId: number, message: { action?: string }) => {
      if (message?.action === 'locateSentence') {
        started.resolve()
        return content.promise
      }
      return Promise.resolve()
    })
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue(owningWindow(7))
    ;(chrome.runtime.getURL as jest.Mock).mockReturnValue(locatePanelUrl)
    const reply = sendLocate(source)
    try {
      await started.promise
      await new Promise(resolve =>
        listener({ type: 'accountSignedOut' }, {}, resolve)
      )
      content.resolve({ success: true })
      await expect(reply).resolves.toEqual({ success: false })
    } finally {
      content.resolve({ success: true })
      __resetClerkClientCacheForTests()
      setClerkSession('clerk-session-jwt')
    }
  })

  it.each([
    'valid',
    'missing owner',
    'other owner',
    'missing document',
    'missing frame',
    'invalid anchor',
    'oversized',
    'different sentence',
    'phrase',
    'old message',
  ])('handles %s sentence source metadata', async scenario => {
    const sentence =
      scenario === 'oversized' ? 'a'.repeat(1025) : 'Cats are great pets.'
    const source = {
      bookKey: 'https://example.com/book',
      ...(scenario === 'missing owner'
        ? {}
        : { owner: scenario === 'other owner' ? 'user-b' : 'user-a' }),
      anchor: {
        sentence:
          scenario === 'different sentence' ? 'Dogs are great pets.' : sentence,
        before: '',
        after: '',
        offset: scenario === 'invalid anchor' ? -1 : 0,
        articleLength: sentence.length,
        sourceUrl: 'https://example.com/book',
        title: 'Book',
        occurredAt: 1234,
      },
      tabId: 99,
      frameId: 99,
      documentId: 'spoofed',
    }
    const response = await new Promise(resolve =>
      listener(
        {
          type: 'openSentencePanel',
          word: '',
          sentence,
          ...(scenario === 'phrase' ? { phrase: 'great pets' } : {}),
          ...(scenario === 'old message' ? {} : { source }),
        },
        {
          tab: { id: 7 },
          documentId:
            scenario === 'missing document' ? undefined : 'actual-document',
          frameId: scenario === 'missing frame' ? undefined : 2,
        },
        resolve
      )
    )
    expect(response).toEqual({ success: true, panelOpened: true })
    const writes = (chrome.storage.session.set as jest.Mock).mock.calls
      .map(([data]) => data)
      .filter(data =>
        Object.keys(data).some(key => key.startsWith('enx-pending-sentence:'))
      )
    expect(writes).toEqual([
      {
        'enx-pending-sentence:7': expect.objectContaining({
          sentence,
          eventId: expect.any(String),
        }),
      },
    ])
    const pending = writes[0]['enx-pending-sentence:7']
    if (scenario === 'valid') {
      expect(pending.source).toEqual({
        ...source,
        tabId: 7,
        frameId: 2,
        documentId: 'actual-document',
      })
    } else {
      expect(pending).not.toHaveProperty('source')
    }
  })

  it.each([
    'phrase',
    'unowned',
    'owned',
    'phrase first',
    'failed authentication',
  ])('publishes a delayed sentence and %s in receipt order', async scenario => {
    const sentence = 'Cats are great pets.'
    const auth = deferred<AuthClient>()
    createClient.mockReturnValue(auth.promise)
    const source = sentenceSource(sentence)
    const sender = { tab: { id: 7 }, documentId: 'doc', frameId: 0 }
    const request = { type: 'openSentencePanel', word: '', sentence, source }
    const phrase = { ...request, phrase: 'great pets' }
    const next = scenario.includes('phrase')
      ? phrase
      : {
          ...request,
          source:
            scenario === 'owned'
              ? { ...source, anchor: { ...source.anchor, offset: 30 } }
              : undefined,
        }
    const messages =
      scenario === 'phrase first' ? [next, request] : [request, next]
    const replies = messages.map(
      message => new Promise(resolve => listener(message, sender, resolve))
    )
    expect(chrome.sidePanel.open).toHaveBeenCalledTimes(2)
    // Let the unauthenticated message finish validation before the older one.
    await new Promise(resolve => setTimeout(resolve, 0))
    const client = fakeSession('user-a')
    if (scenario === 'failed authentication')
      client.classifySession = async () => 'unconfirmed'
    auth.resolve(client)
    await Promise.all(replies)
    const writes = pendingWrites()
    expect(writes).toHaveLength(2)
    expect(writes.map(event => event.phrase)).toEqual(
      messages.map(message =>
        'phrase' in message ? message.phrase : undefined
      )
    )
    expect(writes[0].eventId).not.toBe(writes[1].eventId)
    if (scenario.includes('phrase')) {
      expect(writes[scenario === 'phrase first' ? 0 : 1].source).toBeUndefined()
    } else {
      const store = createPanelHistoryStore(createFakePanelHistoryDeps())
      await store.claimSentenceEvent(7, writes[0])
      const result = await store.claimSentenceEvent(7, writes[1])
      expect(result.state.entries[0]).toMatchObject({
        source: writes[1].source,
      })
      expect(writes[0].source?.owner).toBe(
        scenario === 'failed authentication' ? undefined : 'user-a'
      )
      expect(writes[1].source?.anchor.offset).toBe(
        scenario === 'owned' ? 30 : undefined
      )
    }
  })

  it('fences a delayed capture across sign-out and publishes it before the new account gesture', async () => {
    const send = (request: unknown, sender = {}) =>
      new Promise(resolve => listener(request, sender, resolve))
    expect(await send({ type: 'learningAccess' })).toEqual({
      access: 'signed-in',
      subject: 'user-a',
    })
    const client = (await createClient.mock.results[0].value) as AuthClient
    const held = deferred<'present'>()
    client.classifySession = () => held.promise
    const sentence = 'Cats are great pets.'
    const sender = { tab: { id: 7 }, documentId: 'doc', frameId: 0 }
    const request = {
      type: 'openSentencePanel',
      word: '',
      sentence,
      source: sentenceSource(sentence),
    }
    const old = send(request, sender)
    const oldAccess = send({ type: 'learningAccess' })
    await new Promise(resolve => setTimeout(resolve, 0))
    await send({ type: 'accountSignedOut' })
    clerkUserId = 'user-b'
    await send({ type: 'learningAccess' })
    expect(await send({ type: 'learningAccess' })).toEqual({
      access: 'signed-in',
      subject: 'user-b',
    })
    const fresh = send(
      { ...request, source: { ...request.source, owner: 'user-b' } },
      sender
    )
    expect(chrome.sidePanel.open).toHaveBeenCalledTimes(2)
    await new Promise(resolve => setTimeout(resolve, 0))
    held.resolve('present')
    await Promise.all([old, fresh])
    expect(await oldAccess).not.toHaveProperty('subject')
    const stale = send(request, sender)
    expect(chrome.sidePanel.open).toHaveBeenCalledTimes(3)
    await stale
    const writes = pendingWrites()
    expect(writes.map(event => event.source?.owner)).toEqual([
      undefined,
      'user-b',
      undefined,
    ])
    const store = createPanelHistoryStore(createFakePanelHistoryDeps())
    await store.claimSentenceEvent(7, writes[0])
    const newest = await store.claimSentenceEvent(7, writes[1])
    expect(newest.state.entries[0]).toMatchObject({ source: writes[1].source })
    const unavailable = await store.claimSentenceEvent(7, writes[2])
    expect(unavailable.state.entries[0]).toMatchObject({ source: undefined })
  })

  it('clears a closed tab after its reserved pending publications', async () => {
    const auth = deferred<AuthClient>()
    createClient.mockReturnValue(auth.promise)
    const sentence = 'Cats are great pets.'
    const publish = () => new Promise(resolve => listener(
      { type: 'openSentencePanel', sentence, source: sentenceSource(sentence) },
      { tab: { id: 7 }, documentId: 'doc', frameId: 0 }, resolve
    ))
    const pending = [publish(), publish()]
    const removePendingKeys = jest.fn(async () => undefined)
    const clearing = clearTabSidePanelSession(7, {
      ...createFakePanelHistoryDeps(), removePendingKeys,
    })
    pending.push(publish())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(removePendingKeys).not.toHaveBeenCalled()
    auth.resolve(fakeSession('user-a'))
    await Promise.all([...pending, clearing])
    expect(removePendingKeys).toHaveBeenCalledTimes(1)
    expect(pendingWrites()).toEqual([])
  })

  it('fires sidePanel.open() synchronously from the listener, before the storage write', async () => {
    const calls: string[] = []
    ;(chrome.sidePanel.open as jest.Mock).mockImplementation(async () => {
      calls.push('sidePanel.open')
    })
    ;(chrome.storage.session.set as jest.Mock).mockImplementation(async () => {
      calls.push('storage.session.set')
    })

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 7,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 7 })
    expect(calls).toEqual(['sidePanel.open', 'storage.session.set'])
  })

  it('falls back to a getContexts() probe when the gesture did not forward', async () => {
    ;(chrome.sidePanel.open as jest.Mock).mockRejectedValue(
      new Error(
        'sidePanel.open() may only be called in response to a user gesture'
      )
    )
    ;(chrome.runtime.getContexts as jest.Mock).mockResolvedValue([
      { contextType: 'BACKGROUND' },
      {
        contextType: 'SIDE_PANEL',
        documentUrl: 'chrome-extension://test/sidepanel.html?tabId=7',
      },
    ])

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7, windowId: 3 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(chrome.storage.session.set).toHaveBeenCalled()
  })

  it('reports panelOpened:false when the gesture did not forward and no panel is open', async () => {
    ;(chrome.sidePanel.open as jest.Mock).mockRejectedValue(
      new Error(
        'sidePanel.open() may only be called in response to a user gesture'
      )
    )
    ;(chrome.runtime.getContexts as jest.Mock).mockResolvedValue([
      { contextType: 'BACKGROUND' },
    ])

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: false })
  })

  it("reports panelOpened:false when only another tab's panel is open", async () => {
    ;(chrome.sidePanel.open as jest.Mock).mockRejectedValue(
      new Error(
        'sidePanel.open() may only be called in response to a user gesture'
      )
    )
    ;(chrome.runtime.getContexts as jest.Mock).mockResolvedValue([
      {
        contextType: 'SIDE_PANEL',
        documentUrl: 'chrome-extension://test/sidepanel.html?tabId=8',
      },
    ])

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: false })
  })

  it('leaves phrase undefined for the existing whole-sentence/single-word callers', async () => {
    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(chrome.storage.session.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'enx-pending-sentence:7': expect.objectContaining({
          word: 'great',
          phrase: undefined,
          eventId: expect.any(String),
        }),
      })
    )
  })
})

describe('background onMessage / translateSentenceWithWords (ADR-023 Decision 9)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(chrome.storage.local.remove as jest.Mock).mockResolvedValue(undefined)
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('POSTs the sentence with each full dictionary definition and maps the glosses', async () => {
    const dictionaryDefinition =
      'plural of cat\nnoun: a small domesticated feline.\nnoun: a member of the cat family.'
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, {
        success: true,
        chinese: '猫是很棒的宠物。',
        words: [
          { word: 'cats', chinese: '猫', why: '' },
          { word: 'great', chinese: '极好的', why: '语气更强' },
        ],
      })
    )

    const response = await send({
      type: 'translateSentenceWithWords',
      sentence: ' Cats are great pets. ',
      sentenceWords: [
        { word: 'cats', dictionaryDefinition },
        { word: 'great', dictionaryDefinition: '' },
      ],
    })

    expect(response).toEqual({
      success: true,
      chinese: '猫是很棒的宠物。',
      words: [
        { word: 'cats', chinese: '猫', why: '' },
        { word: 'great', chinese: '极好的', why: '语气更强' },
      ],
    })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toContain('/api/translate/sentence-with-words')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      sentence: 'Cats are great pets.',
      words: [
        { word: 'cats', dictionaryDefinition },
        { word: 'great', dictionaryDefinition: '' },
      ],
    })
  })

  it.each([
    ['translateSentence', '/api/translate/sentence', {}],
    [
      'translateSentenceWithWords',
      '/api/translate/sentence-with-words',
      { sentenceWords: [{ word: 'cats', dictionaryDefinition: 'd' }] },
    ],
  ])(
    '%s relays the request-level explanationLanguage',
    async (type, path, extra) => {
      ;(global.fetch as jest.Mock).mockResolvedValue(
        jsonResponse(200, { success: true, chinese: '猫', words: [] })
      )
      await send({
        type,
        sentence: 'Cats are great.',
        explanationLanguage: 'zh-Hans',
        ...extra,
      })
      await send({ type, sentence: 'Cats are great.', ...extra })
      const calls = (global.fetch as jest.Mock).mock.calls
      expect(calls[0][0]).toContain(path)
      expect(JSON.parse(calls[0][1].body)).toMatchObject({
        explanationLanguage: 'zh-Hans',
      })
      expect(JSON.parse(calls[1][1].body)).not.toHaveProperty(
        'explanationLanguage'
      )
    }
  )

  it('POSTs the full word-in-context definition as dictionaryDefinition', async () => {
    const dictionaryDefinition =
      'plural of pet\nnoun: an animal kept for companionship.\nnoun: a person treated with special favour.'
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, chinese: '宠物', why: '' })
    )
    await send({
      type: 'translateWordInContext',
      sentence: 'Cats are great pets.',
      word: 'pets',
      dictionaryDefinition,
    })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toContain('/api/translate/word-in-context')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      sentence: 'Cats are great pets.',
      word: 'pets',
      dictionaryDefinition,
    })
  })

  it.each([
    [
      'translateSentence',
      '/api/translate/sentence',
      { sentence: 'Cats are great pets.' },
    ],
    [
      'translateWordInContext',
      '/api/translate/word-in-context',
      {
        sentence: 'Cats are great pets.',
        word: 'pets',
        dictionaryDefinition: 'x',
      },
    ],
    [
      'translateSentenceWithWords',
      '/api/translate/sentence-with-words',
      {
        sentence: 'Cats are great pets.',
        sentenceWords: [{ word: 'pets', dictionaryDefinition: 'x' }],
      },
    ],
  ])(
    'forwards explanationLanguage in the %s request body (ADR-146)',
    async (type, path, message) => {
      ;(global.fetch as jest.Mock).mockResolvedValueOnce(
        jsonResponse(200, { success: true, chinese: 'x', why: '', words: [] })
      )
      await send({ type, ...message, explanationLanguage: 'en' })
      const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
      expect(url).toContain(path)
      expect(JSON.parse(init.body).explanationLanguage).toBe('en')
    }
  )

  it('POSTs the sense list and lemma note of a standalone word and returns the pick', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, chinese: '宠物', why: '', sense: 2 })
    )
    const response = await send({
      type: 'translateWordInContext',
      sentence: 'Cats are great pets.',
      word: 'pets',
      dictionaryDefinition: 'x',
      dictionarySenses: ['noun: a.', 'noun: b.'],
      lemmaNote: 'plural of pet',
    })
    const [, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({
      sentence: 'Cats are great pets.',
      word: 'pets',
      dictionaryDefinition: 'x',
      dictionarySenses: ['noun: a.', 'noun: b.'],
      lemmaNote: 'plural of pet',
    })
    expect(response).toMatchObject({ success: true, sense: 2 })
  })

  it('returns the simpler synonym of a standalone word and accepts a reply without one', async () => {
    ;(global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        jsonResponse(200, {
          success: true,
          chinese: 'in many countries',
          why: '',
          synonym: 'global',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { success: true, chinese: '宠物', why: '' })
      )
    const request = {
      type: 'translateWordInContext',
      sentence: 'Cats are great pets.',
      word: 'pets',
      dictionaryDefinition: 'x',
    }
    expect(await send(request)).toMatchObject({
      success: true,
      synonym: 'global',
    })
    expect(await send(request)).not.toHaveProperty('synonym')
  })

  it('returns each combined word its synonym and accepts words without one', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, {
        success: true,
        chinese: 'Cats are good.',
        words: [
          { word: 'cats', chinese: 'felines', why: '', synonym: 'kittens' },
          { word: 'great', chinese: 'good', why: '' },
        ],
      })
    )
    const response = await send({
      type: 'translateSentenceWithWords',
      sentence: 'Cats are great.',
      sentenceWords: [
        { word: 'cats', dictionaryDefinition: '' },
        { word: 'great', dictionaryDefinition: '' },
      ],
    })
    expect(response).toMatchObject({
      words: [
        expect.objectContaining({ synonym: 'kittens' }),
        expect.not.objectContaining({ synonym: expect.anything() }),
      ],
    })
  })

  it('POSTs the sense list of each combined word and returns each pick', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, {
        success: true,
        chinese: '猫很棒。',
        words: [
          { word: 'cats', chinese: '猫', why: '', sense: 1 },
          { word: 'great', chinese: '棒', why: '' },
        ],
      })
    )
    const response = await send({
      type: 'translateSentenceWithWords',
      sentence: 'Cats are great.',
      sentenceWords: [
        {
          word: 'cats',
          dictionaryDefinition: 'd',
          dictionarySenses: ['noun: a.'],
          lemmaNote: 'plural of cat',
        },
        { word: 'great', dictionaryDefinition: '', dictionarySenses: [] },
      ],
    })
    const [, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(JSON.parse(init.body).words).toEqual([
      {
        word: 'cats',
        dictionaryDefinition: 'd',
        dictionarySenses: ['noun: a.'],
        lemmaNote: 'plural of cat',
      },
      { word: 'great', dictionaryDefinition: '' },
    ])
    expect(response).toMatchObject({
      words: [expect.objectContaining({ sense: 1 }), expect.anything()],
    })
  })

  it.each([
    'translateSentence',
    'translateWordInContext',
    'translateSentenceWithWords',
  ])(
    'carries the explanation language of a %s answer (ADR-103)',
    async type => {
      ;(global.fetch as jest.Mock).mockResolvedValueOnce(
        jsonResponse(200, {
          success: true,
          chinese: 'a small animal',
          explanationLanguage: 'en',
        })
      )

      const response = await send({
        type,
        sentence: 'Cats.',
        word: 'cats',
        sentenceWords: [{ word: 'cats', dictionaryDefinition: '' }],
      })

      expect(response).toMatchObject({
        success: true,
        explanationLanguage: 'en',
      })
    }
  )

  it.each(['translateSentence', 'translateSentenceWithWords'])(
    'carries the span pairs of a %s answer (ADR-103)',
    async type => {
      const pairs = [{ original: 'cats', translation: '猫' }]
      ;(global.fetch as jest.Mock).mockResolvedValueOnce(
        jsonResponse(200, { success: true, chinese: '猫。', pairs })
      )
      const response = await send({
        type,
        sentence: 'Cats.',
        sentenceWords: [{ word: 'cats', dictionaryDefinition: '' }],
      })
      expect(response).toMatchObject({ success: true, pairs })
    }
  )

  it('normalizes a missing words array to an empty list', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, chinese: '猫。' })
    )
    const response = await send({
      type: 'translateSentenceWithWords',
      sentence: 'Cats.',
      sentenceWords: [{ word: 'cats', dictionaryDefinition: '' }],
    })
    expect(response).toEqual({ success: true, chinese: '猫。', words: [] })
  })

  it('propagates the HTTP status on failure', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(402, { success: false, message: 'Insufficient credit.' })
    )
    const response = (await send({
      type: 'translateSentenceWithWords',
      sentence: 'Cats.',
      sentenceWords: [{ word: 'cats', dictionaryDefinition: '' }],
    })) as { success: boolean; status?: number }
    expect(response.success).toBe(false)
    expect(response.status).toBe(402)
  })

  it('rejects a request without words before calling the API', async () => {
    const response = await send({
      type: 'translateSentenceWithWords',
      sentence: 'Cats.',
      sentenceWords: [],
    })
    expect(response).toEqual({
      success: false,
      error: 'sentence and words are required',
    })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('background onMessage / submitPageReport (ADR-010 Decision 8)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      version: '1.0.1',
    })
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('POSTs the cleaned URL the prompt showed to /api/feedback as a page_report (ADR-076)', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, recorded: true })
    )
    const shown = sanitizePageUrl(
      'https://user:pw@x.com/unsub/jane@example.com/status/1?s=20#top'
    )!

    const response = await send({
      type: 'submitPageReport',
      pageReport: { url: shown, reason: 'no-article-node', adapter: 'x' },
    })

    expect(response).toMatchObject({ success: true })
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toMatch(/\/api\/feedback$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      kind: 'page_report',
      url: 'https://x.com/unsub/:redacted/status/1',
      context: { adapter: 'x', extVersion: '1.0.1' },
      details: { reason: 'no-article-node' },
    })
  })

  it("passes the server's daily-limit message back to the popup", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(429, {
        success: false,
        code: 'feedback_limit_exceeded',
        message: 'Daily feedback limit reached. Please try again tomorrow.',
      })
    )

    const response = await send({
      type: 'submitPageReport',
      pageReport: { url: 'https://x.com/a', reason: 'error', adapter: 'x' },
    })

    expect(response).toMatchObject({
      success: false,
      error: 'Daily feedback limit reached. Please try again tomorrow.',
      code: 'feedback_limit_exceeded',
    })
  })

  it('reports failure to the popup instead of dropping a report the user confirmed', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(500, {
        success: false,
        message: 'could not record the report',
      })
    )

    const response = (await send({
      type: 'submitPageReport',
      pageReport: {
        url: 'https://x.com/a/status/1',
        reason: 'error',
        adapter: 'x',
      },
    })) as { success: boolean }

    expect(response.success).toBe(false)
  })

  it('rejects a request with no URL without calling the API', async () => {
    const response = await send({ type: 'submitPageReport' })

    expect(response).toEqual({ success: false, error: 'Missing report' })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('background onMessage / submitFeedback (ADR-076)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      version: '1.0.1',
    })
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  const context = {
    browser: 'Chrome 142',
    learningMode: true,
    adapter: 'default',
    articleSource: 'auto',
  }

  it.each([
    ['a page URL', 'https://example.com/a'],
    ['no page', ''],
  ])(
    'POSTs text feedback with %s, the context and the extension version',
    async (_name, url) => {
      ;(global.fetch as jest.Mock).mockResolvedValueOnce(
        jsonResponse(200, { success: true, recorded: true })
      )

      const response = await send({
        type: 'submitFeedback',
        feedback: { text: 'The popover hides the word', url, context },
      })

      expect(response).toMatchObject({ success: true })
      const [endpoint, init] = (global.fetch as jest.Mock).mock.calls[0]
      expect(endpoint).toMatch(/\/api\/feedback$/)
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toEqual({
        kind: 'text',
        url,
        text: 'The popover hides the word',
        context: { appVersion: '1.0.1', ...context },
        details: {},
      })
    }
  )

  it('sends only the context fields the server knows', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, recorded: true })
    )

    await send({
      type: 'submitFeedback',
      feedback: {
        text: 'hi',
        url: '',
        context: {
          browser: 'Chrome 142',
          learningMode: false,
          pageTitle: 'secret',
        },
      },
    })

    const [, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(JSON.parse(init.body).context).toEqual({
      appVersion: '1.0.1',
      browser: 'Chrome 142',
      learningMode: false,
    })
  })

  it.each([
    [400, 'invalid feedback: url "foo" is not a web page'],
    [429, 'Daily feedback limit reached. Please try again tomorrow.'],
  ])(
    "passes the status and the API's message back for a %i",
    async (status, message) => {
      ;(global.fetch as jest.Mock).mockResolvedValueOnce(
        jsonResponse(status, { success: false, message })
      )

      const response = await send({
        type: 'submitFeedback',
        feedback: { text: 'hi', url: 'foo', context },
      })

      expect(response).toMatchObject({ success: false, status, error: message })
    }
  )

  it('rejects a message with no text without calling the API', async () => {
    const response = await send({ type: 'submitFeedback' })

    expect(response).toEqual({ success: false, error: 'Missing feedback' })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('still refuses a kind "text" message with empty text', async () => {
    const response = await send({
      type: 'submitFeedback',
      feedback: { kind: 'text', text: '', url: '', context },
    })

    expect(response).toEqual({ success: false, error: 'Missing feedback' })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('POSTs a definition report with its kind, details and empty text', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, recorded: true })
    )
    const details = {
      word: 'run',
      explanationLanguage: 'en',
      definition: 'v. to move fast',
      category: 'wrong_meaning',
    }

    const agent = jest
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36')
    const response = await send({
      type: 'submitFeedback',
      feedback: {
        kind: 'definition',
        text: '',
        url: 'https://example.com/a',
        details,
        context: { learningMode: true },
      },
    })
    agent.mockRestore()

    expect(response).toMatchObject({ success: true })
    const [, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({
      kind: 'definition',
      url: 'https://example.com/a',
      text: '',
      context: {
        appVersion: '1.0.1',
        browser: 'Chrome 142',
        learningMode: true,
      },
      details,
    })
  })

  it("names the browser itself for a definition report, whatever the caller's context says", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, recorded: true })
    )
    const agent = jest
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
      )
    try {
      await send({
        type: 'submitFeedback',
        feedback: {
          kind: 'definition',
          text: '',
          url: '',
          details: { word: 'run' },
          context: { browser: 'Spoofed 1', learningMode: false },
        },
      })
      await send({
        type: 'submitFeedback',
        feedback: {
          kind: 'definition',
          text: '',
          url: '',
          details: { word: 'run' },
          context: { learningMode: false },
        },
      })
    } finally {
      agent.mockRestore()
    }

    const bodies = (global.fetch as jest.Mock).mock.calls.map(([, init]) =>
      JSON.parse(init.body)
    )
    expect(bodies.map(body => body.context.browser)).toEqual([
      'Chrome 142',
      'Chrome 142',
    ])
  })
})

describe('background onMessage / submitArticleChoice (ADR-073)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      version: '1.0.1',
    })
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('POSTs an article_choice record with the extension version and only the known fields, no text', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true, recorded: true })
    )

    const response = await send({
      type: 'submitArticleChoice',
      articleChoice: {
        url: 'https://example.com/story',
        adapter: 'default',
        selector: '[id="picked"]',
        autoSource: 'article',
        autoSelector: '.gh-content',
        autoPlatform: 'ghost',
        title: 'secret',
      },
    })

    expect(response).toMatchObject({ success: true })
    const [endpoint, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(endpoint).toMatch(/\/api\/feedback$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      kind: 'article_choice',
      url: 'https://example.com/story',
      context: { adapter: 'default', extVersion: '1.0.1' },
      details: {
        selector: '[id="picked"]',
        autoSource: 'article',
        autoSelector: '.gh-content',
        autoPlatform: 'ghost',
      },
    })
  })

  it('rejects a message with no selector without calling the API', async () => {
    const response = await send({
      type: 'submitArticleChoice',
      articleChoice: { url: 'https://example.com/story' },
    })

    expect(response).toMatchObject({ success: false })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('background onMessage / savePage (ADR-032)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('POSTs the page URL and title to /api/saved-pages and returns what was stored', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(201, {
        success: true,
        created: true,
        page: {
          id: 'p1',
          url: 'https://www.infoq.com/articles/kube',
          title: 'Kube',
          host: 'www.infoq.com',
        },
      })
    )

    const response = await send({
      type: 'savePage',
      savedPage: {
        url: 'https://www.infoq.com/articles/kube?utm_source=x#top',
        title: 'Kube',
      },
    })

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toContain('/api/saved-pages')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      url: 'https://www.infoq.com/articles/kube?utm_source=x#top',
      title: 'Kube',
    })
    expect(response).toMatchObject({
      success: true,
      data: {
        created: true,
        page: { url: 'https://www.infoq.com/articles/kube' },
      },
    })
  })

  it("passes the server's own message and status through when the save is refused", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(422, {
        success: false,
        message: 'You can save up to 1000 pages. Delete some to save more.',
      })
    )

    const response = await send({
      type: 'savePage',
      savedPage: { url: 'https://example.com/one-too-many', title: 't' },
    })

    expect(response).toEqual({
      success: false,
      error: 'You can save up to 1000 pages. Delete some to save more.',
      status: 422,
    })
  })

  it('rejects a request with no URL without calling the API', async () => {
    const response = await send({
      type: 'savePage',
      savedPage: { url: '', title: 't' },
    })

    expect(response).toEqual({ success: false, error: 'Missing page' })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('background onMessage / removeSavedPage (ADR-032 Decision 4a)', () => {
  const listener = onMessageListener

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  const send = (request: unknown): Promise<unknown> =>
    new Promise(resolve => listener(request, {}, resolve))

  it('DELETEs the saved page by id and sends no page address', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, { success: true })
    )

    const response = await send({ type: 'removeSavedPage', savedPageId: 'p1' })

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0]
    expect(url).toMatch(/\/api\/saved-pages\/p1$/)
    expect(init.method).toBe('DELETE')
    expect(init.body).toBeUndefined()
    expect(response).toMatchObject({ success: true })
  })

  it('passes a 404 through so the popup can tell the page is already gone', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(404, { success: false, message: 'saved page not found' })
    )

    const response = await send({ type: 'removeSavedPage', savedPageId: 'p1' })

    expect(response).toMatchObject({ success: false, status: 404 })
  })

  it('rejects a request with no id without calling the API', async () => {
    const response = await send({ type: 'removeSavedPage' })

    expect(response).toEqual({ success: false, error: 'Missing saved page' })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('background extension icon', () => {
  const click = (chrome.action.onClicked.addListener as jest.Mock).mock
    .calls[0][0]

  beforeEach(() => {
    jest.resetAllMocks()
    setClerkSession('clerk-session-jwt')
  })

  it('delivers activation to the top frame and discards its response', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(routeToFrame(() => ({ success: false })))
    await expect(click({ id: 7 })).resolves.toBeUndefined()
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'enxRun' },
      { frameId: 0 }
    )
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('logs a delivery failure when only a child listens, without injecting', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame()
    )
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await click({ id: 7 })
      expect(error).toHaveBeenCalledWith(
        'Error sending message to tab:',
        expect.any(Error)
      )
      expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })
})

describe('background onMessageExternal (ADR-019 web -> extension channel)', () => {
  const external = onMessageExternalListener

  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      version: '1.2.3',
    })
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
    jest
      .mocked(chrome.action.getUserSettings)
      .mockResolvedValue({ isOnToolbar: false })
  })

  const call = (
    message: unknown,
    sender: Partial<chrome.runtime.MessageSender> = {
      origin: 'https://enx.wiloon.com',
      tab: { id: 7 } as chrome.tabs.Tab,
    }
  ): Promise<unknown> =>
    new Promise(resolve =>
      external(message, sender as chrome.runtime.MessageSender, resolve)
    )

  it.each([{ preference: 'dark', updatedAt: 20 }, undefined])(
    'gets theme for a signed-out website: %j',
    async initial => {
      setClerkSession(null)
      jest.mocked(chrome.storage.local.get).mockResolvedValue({
        [THEME_PREFERENCE_KEY]: initial,
      })
      expect(await call({ type: 'enx:get-theme' })).toEqual({
        ok: true,
        record: initial ?? { preference: 'system', updatedAt: null },
      })
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
    }
  )

  it('reports a failed theme read', async () => {
    jest
      .mocked(chrome.storage.local.get)
      .mockRejectedValueOnce(new Error('storage unavailable'))
    expect(await call({ type: 'enx:get-theme' })).toEqual({ ok: false })
  })

  it('answers enx:ping with the extension version', async () => {
    const response = await call({ type: 'enx:ping' })
    expect(response).toEqual({ ok: true, version: '1.2.3' })
  })

  it.each([
    ['present', true, false],
    ['absent', true, true],
    ['absent', false, false],
  ] as const)(
    'reports the activation requirement for %s, previously signed in %s',
    async (session, everSignedIn, required) => {
      setClerkSession(session === 'present' ? 'clerk-session-jwt' : null)
      jest.mocked(chrome.storage.local.get).mockResolvedValue({
        'enx-ever-signed-in': everSignedIn,
      })
      jest
        .mocked(chrome.action.getUserSettings)
        .mockResolvedValue({ isOnToolbar: true })
      expect(await call({ type: 'enx:status' })).toEqual({
        ok: true,
        version: '1.2.3',
        isOnToolbar: true,
        requiresSignInForLearningMode: required,
      })
    }
  )

  it.each(['unconfirmed session', 'failed load', 'failed storage'])(
    'omits the activation requirement after %s and retries on the next poll',
    async failure => {
      jest.mocked(chrome.storage.local.get).mockResolvedValue({
        'enx-ever-signed-in': true,
      })
      const client = fakeSessionClient()
      if (failure === 'unconfirmed session') {
        client.classifySession = jest
          .fn()
          .mockResolvedValueOnce('unconfirmed')
          .mockResolvedValue('present')
        createClient.mockResolvedValue(client)
      } else if (failure === 'failed load') {
        createClient.mockRejectedValueOnce(new Error('load failed'))
      } else {
        setClerkSession(null)
        let failed = false
        ;(chrome.storage.local.get as jest.Mock).mockImplementation(
          async key => {
            if (key === 'enx-ever-signed-in' && !failed) {
              failed = true
              throw new Error('storage failed')
            }
            return {}
          }
        )
      }
      const status = () => call({ type: 'enx:status' })
      expect(await status()).toEqual({
        ok: true,
        version: '1.2.3',
        isOnToolbar: false,
      })
      expect(await status()).toHaveProperty(
        'requiresSignInForLearningMode',
        false
      )
    }
  )

  it('answers before the website deadline and reports the delayed capability on a later poll', async () => {
    jest.useFakeTimers()
    try {
      const auth = deferred<AuthClient>()
      createClient.mockReturnValue(auth.promise)
      const reply = jest.fn()
      const status = () => call({ type: 'enx:status' })
      void status().then(reply)
      await jest.advanceTimersByTimeAsync(1500)
      expect(reply).toHaveBeenCalledWith({
        ok: true,
        version: '1.2.3',
        isOnToolbar: false,
      })
      const client = fakeSessionClient()
      client.classifySession = jest
        .fn()
        .mockResolvedValueOnce('present')
        .mockReturnValue(deferred<'present'>().promise)
      auth.resolve(client)
      await jest.advanceTimersByTimeAsync(0)
      const later = jest.fn()
      void status().then(later)
      await jest.advanceTimersByTimeAsync(1500)
      expect(later).toHaveBeenCalledWith(
        expect.objectContaining({ requiresSignInForLearningMode: false })
      )
      const third = jest.fn()
      void status().then(third)
      await jest.advanceTimersByTimeAsync(1500)
      expect(third).toHaveBeenCalledWith(
        expect.objectContaining({ requiresSignInForLearningMode: false })
      )
      expect(client.classifySession).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it.each([100, 1500])(
    'invalidates a delayed capability across a session change after %i ms',
    async delay => {
      jest.useFakeTimers()
      try {
        const auth = deferred<AuthClient>()
        createClient.mockReturnValueOnce(auth.promise)
        const status = () => call({ type: 'enx:status' })
        const old = status()
        await jest.advanceTimersByTimeAsync(delay)
        setClerkSession(null)
        jest.mocked(chrome.storage.local.get).mockResolvedValue({
          'enx-ever-signed-in': true,
        })
        await emitSessionChange()
        expect(await status()).toHaveProperty(
          'requiresSignInForLearningMode',
          true
        )
        auth.resolve(fakeSession('old-user'))
        await jest.advanceTimersByTimeAsync(0)
        expect(await old).not.toHaveProperty('requiresSignInForLearningMode')
        expect(await status()).toHaveProperty(
          'requiresSignInForLearningMode',
          true
        )
      } finally {
        jest.useRealTimers()
      }
    }
  )

  it('invalidates a settled capability across a session change', async () => {
    const status = () => call({ type: 'enx:status' })
    expect(await status()).toHaveProperty(
      'requiresSignInForLearningMode',
      false
    )
    setClerkSession(null)
    await emitSessionChange()
    expect(await status()).toHaveProperty('requiresSignInForLearningMode', true)
  })

  it('omits a settled capability superseded while Chrome status is pending', async () => {
    jest.useFakeTimers()
    try {
      const toolbar = deferred<{ isOnToolbar: boolean }>()
      jest.mocked(chrome.action.getUserSettings).mockReturnValueOnce(toolbar.promise)
      const status = () => call({ type: 'enx:status' })
      const old = status()
      await jest.advanceTimersByTimeAsync(100)
      expect(await status()).toHaveProperty('requiresSignInForLearningMode', false)
      setClerkSession(null)
      await emitSessionChange()
      toolbar.resolve({ isOnToolbar: false })
      expect(await old).not.toHaveProperty('requiresSignInForLearningMode')
    } finally {
      jest.useRealTimers()
    }
  })

  // ADR-047 Decision 4: /welcome ticks "Pin the icon" from this.
  it('answers enx:status with the version and whether the icon is pinned', async () => {
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: true,
    })
    expect(await call({ type: 'enx:status' })).toEqual({
      ok: true,
      version: '1.2.3',
      requiresSignInForLearningMode: false,
      isOnToolbar: true,
    })
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: false,
    })
    expect(await call({ type: 'enx:status' })).toEqual({
      ok: true,
      version: '1.2.3',
      requiresSignInForLearningMode: false,
      isOnToolbar: false,
    })
  })

  it('still answers enx:status when Chrome cannot report the toolbar setting', async () => {
    ;(chrome.action.getUserSettings as jest.Mock).mockRejectedValue(
      new Error('unsupported')
    )
    expect(await call({ type: 'enx:status' })).toEqual({
      ok: true,
      version: '1.2.3',
      requiresSignInForLearningMode: false,
      isOnToolbar: false,
    })
  })

  it.each([
    [
      [{ name: TOGGLE_LEARNING_MODE_COMMAND, shortcut: 'Alt+X' }],
      { bound: true, key: 'Alt+X' },
    ],
    [[{ name: TOGGLE_LEARNING_MODE_COMMAND, shortcut: '' }], { bound: false }],
  ])(
    'reports the actual learning mode shortcut for %j',
    async (commands, shortcut) => {
      ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
        isOnToolbar: true,
      })
      ;(chrome.commands.getAll as jest.Mock).mockResolvedValue(commands)
      expect(await call({ type: 'enx:status' })).toEqual({
        ok: true,
        version: '1.2.3',
        requiresSignInForLearningMode: false,
        isOnToolbar: true,
        shortcut,
      })
    }
  )

  it('still reports status when reading commands fails', async () => {
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: true,
    })
    ;(chrome.commands.getAll as jest.Mock).mockRejectedValue(
      new Error('unavailable')
    )
    expect(await call({ type: 'enx:status' })).toEqual({
      ok: true,
      version: '1.2.3',
      requiresSignInForLearningMode: false,
      isOnToolbar: true,
    })
  })

  it('drops enx:status from an origin that is not an enx-ui origin', async () => {
    const sendResponse = jest.fn()
    const keptOpen = external(
      { type: 'enx:status' },
      { origin: 'https://evil.example' } as chrome.runtime.MessageSender,
      sendResponse
    )
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(keptOpen).toBe(false)
    expect(sendResponse).not.toHaveBeenCalled()
    expect(chrome.action.getUserSettings).not.toHaveBeenCalled()
  })

  it('runs enxRun on the sender tab for enx:enable-reader when signed in', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(routeToFrame(() => ({ success: false })))
    const response = await call({ type: 'enx:enable-reader' })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'enxRun' },
      { frameId: 0 }
    )
    expect(response).toEqual({ ok: true })
  })

  it('refuses enx:enable-reader when signed out, without touching the tab', async () => {
    signedInBefore()
    setClerkSession(null)
    const response = await call({ type: 'enx:enable-reader' })
    expect(response).toEqual({ ok: false, reason: 'signed-out' })
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it('answers with no-content-script when only a child listens', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      routeToFrame()
    )
    const response = await call({ type: 'enx:enable-reader' })
    expect(response).toEqual({
      ok: false,
      reason: 'no-content-script',
      message: 'Could not establish connection. Receiving end does not exist.',
    })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it.each([
    { type: 'enx:enable-reader' },
    { type: 'enx:get-theme' },
    { type: 'enx:set-theme', record: { preference: 'dark', updatedAt: 100 } },
  ])('drops %j from an origin that is not an enx-ui origin', async message => {
    const sendResponse = jest.fn()
    const keptOpen = external(
      message,
      {
        origin: 'https://evil.example',
        tab: { id: 7 } as chrome.tabs.Tab,
      } as chrome.runtime.MessageSender,
      sendResponse
    )
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(keptOpen).toBe(false)
    expect(sendResponse).not.toHaveBeenCalled()
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    expect(chrome.storage.local.get).not.toHaveBeenCalled()
    expect(chrome.storage.local.set).not.toHaveBeenCalled()
  })

  it('keeps the external channel vocabulary at six message types', () => {
    // Guard the explicit dispatch literals against accidental API expansion.
    const types = Array.from(
      external.toString().matchAll(/\btype === ['"]([^'"]+)['"]/g),
      match => match[1]
    )
    expect(types.sort()).toEqual([
      'enx:enable-reader',
      'enx:get-theme',
      'enx:ping',
      'enx:set-theme',
      'enx:signed-in',
      'enx:status',
    ])
  })

  it.each([
    { type: 'enx:frobnicate' },
    {
      type: 'setThemePreference',
      record: { preference: 'dark', updatedAt: 100 },
    },
    { action: 'enxRun' },
  ])(
    'rejects messages outside the fixed channel vocabulary: %j',
    async message => {
      expect(await call(message)).toEqual({ ok: false, reason: 'unknown-type' })
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    }
  )

  // ADR-020: /extension/connected reports a completed web sign-in.
  describe('enx:signed-in return flow', () => {
    const pending = {
      originTabId: 42,
      originWindowId: 7,
      loginTabId: 99,
      createdAt: Date.now(),
    }

    beforeEach(() => {
      ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({
        'enx-signin-return': pending,
      })
      ;(chrome.storage.session.remove as jest.Mock).mockResolvedValue(undefined)
      ;(chrome.tabs.get as jest.Mock).mockResolvedValue({
        id: 99,
        url: 'http://localhost:3000/extension/connected',
      })
      ;(chrome.tabs.remove as jest.Mock).mockResolvedValue(undefined)
      ;(chrome.tabs.update as jest.Mock).mockResolvedValue(undefined)
      ;(chrome.windows.update as jest.Mock).mockResolvedValue(undefined)
      ;(chrome.runtime.getURL as jest.Mock).mockReturnValue('icon-url')
    })

    it('closes the recorded sign-in tab and refocuses the origin tab', async () => {
      const response = await call({ type: 'enx:signed-in' })

      expect(response).toEqual({ ok: true, returned: true })
      expect(chrome.tabs.remove).toHaveBeenCalledWith(99)
      expect(chrome.tabs.update).toHaveBeenCalledWith(42, { active: true })
      expect(chrome.windows.update).toHaveBeenCalledWith(7, { focused: true })
      expect(chrome.notifications.create).toHaveBeenCalled()
      expect(chrome.storage.session.remove).toHaveBeenCalledWith(
        'enx-signin-return'
      )
    })

    it('refuses when signed out, without touching any tab', async () => {
      setClerkSession(null)

      const response = await call({ type: 'enx:signed-in' })

      expect(response).toEqual({ ok: false, reason: 'signed-out' })
      expect(chrome.tabs.remove).not.toHaveBeenCalled()
      expect(chrome.tabs.update).not.toHaveBeenCalled()
    })

    it('leaves the sign-in tab open if the user navigated it away, but still refocuses', async () => {
      ;(chrome.tabs.get as jest.Mock).mockResolvedValue({
        id: 99,
        url: 'http://localhost:3000/billing',
      })

      const response = await call({ type: 'enx:signed-in' })

      expect(response).toEqual({ ok: true, returned: true })
      expect(chrome.tabs.remove).not.toHaveBeenCalled()
      expect(chrome.tabs.update).toHaveBeenCalledWith(42, { active: true })
    })

    it('is a no-op when there is no pending sign-in', async () => {
      ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})

      const response = await call({ type: 'enx:signed-in' })

      expect(response).toEqual({ ok: true, returned: false })
      expect(chrome.tabs.remove).not.toHaveBeenCalled()
      expect(chrome.tabs.update).not.toHaveBeenCalled()
    })

    it('ignores a stale pending record', async () => {
      ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({
        'enx-signin-return': {
          ...pending,
          createdAt: Date.now() - 20 * 60_000,
        },
      })

      const response = await call({ type: 'enx:signed-in' })

      expect(response).toEqual({ ok: true, returned: false })
      expect(chrome.tabs.remove).not.toHaveBeenCalled()
      expect(chrome.storage.session.remove).toHaveBeenCalledWith(
        'enx-signin-return'
      )
    })

    // #526: the origin tab is refocused, not reloaded, so the page-load
    // auto-enable check has to be run again from here.
    describe('auto-enable on the origin tab', () => {
      let tabMessages: { tabId: number; action: string }[]
      let originStatus: unknown

      beforeEach(() => {
        tabMessages = []
        originStatus = { status: 'error', reason: 'session-expired' }
        ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
          host_permissions: [],
          content_scripts: [{ matches: [], js: [] }],
        })
        ;(chrome.permissions.getAll as jest.Mock).mockResolvedValue({
          permissions: [],
          origins: ['https://www.infoq.com/*'],
        })
        // The worker last saw nobody signed in, so this sign-in is an
        // account change that is broadcast to every tab.
        ;(chrome.storage.session.get as jest.Mock).mockImplementation(
          async (key: string) =>
            key === 'enx-account-session-owner'
              ? { 'enx-account-session-owner': null }
              : { 'enx-signin-return': pending }
        )
        ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
        ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 42 }])
        ;(chrome.tabs.get as jest.Mock).mockImplementation(
          async (id: number) =>
            id === 99
              ? { id: 99, url: 'http://localhost:3000/extension/connected' }
              : { id: 42, url: 'https://www.infoq.com/articles/foo' }
        )
        ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
          async (tabId: number, message: { action: string }) => {
            tabMessages.push({ tabId, action: message.action })
            return message.action === 'getLearningModeStatus'
              ? { status: originStatus }
              : { success: true }
          }
        )
      })

      const autoEnables = () =>
        tabMessages.filter(m => m.action === 'autoEnableOnSignInReturn')

      it('asks the origin tab to auto-enable, after the account-change broadcast', async () => {
        await call({ type: 'enx:signed-in' })

        expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
          42,
          { action: 'autoEnableOnSignInReturn' },
          { frameId: 0 }
        )
        const actions = tabMessages.map(m => m.action)
        expect(actions.indexOf('accountChanged')).toBeGreaterThanOrEqual(0)
        expect(actions.indexOf('accountChanged')).toBeLessThan(
          actions.indexOf('autoEnableOnSignInReturn')
        )
      })

      it('leaves an origin tab that is already on alone', async () => {
        originStatus = { status: 'ready' }

        await call({ type: 'enx:signed-in' })

        expect(autoEnables()).toEqual([])
      })

      it('leaves an origin tab on a site that was not granted alone', async () => {
        ;(chrome.permissions.getAll as jest.Mock).mockResolvedValue({
          permissions: [],
          origins: [],
        })

        await call({ type: 'enx:signed-in' })

        expect(autoEnables()).toEqual([])
      })

      it('still answers when the origin tab was closed during sign-in', async () => {
        ;(chrome.tabs.update as jest.Mock).mockRejectedValue(
          new Error('No tab with id: 42')
        )
        ;(chrome.tabs.get as jest.Mock).mockRejectedValue(
          new Error('No tab with id: 42')
        )

        const response = await call({ type: 'enx:signed-in' })

        expect(response).toEqual({ ok: true, returned: true })
        expect(autoEnables()).toEqual([])
      })
    })
  })
})

// adr-039: per-site "Always enable on this site".
describe('background auto-enable wiring (adr-039)', () => {
  const listener = onMessageListener
  // Captured at collection time, before any beforeEach resetAllMocks().
  const firstListener = (event: { addListener: unknown }) =>
    (event.addListener as jest.Mock).mock.calls[0]?.[0] as () => unknown
  const onPermissionsAdded = firstListener(chrome.permissions.onAdded)
  const onPermissionsRemoved = firstListener(chrome.permissions.onRemoved)
  const onStartup = firstListener(chrome.runtime.onStartup)

  beforeAll(async () => {
    await onStartup()
  })

  const JS = ['assets/content.tsx-loader-abc.js']

  function granted(...origins: string[]) {
    ;(chrome.permissions.getAll as jest.Mock).mockResolvedValue({
      permissions: [],
      origins,
    })
  }

  const ask = (
    sender: unknown,
    request: unknown = { action: 'shouldAutoEnable' }
  ) =>
    new Promise(resolve => {
      listener(request, sender, resolve)
    })

  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      host_permissions: [],
      content_scripts: [{ matches: [], js: JS }],
    })
    ;(
      chrome.scripting.getRegisteredContentScripts as jest.Mock
    ).mockResolvedValue([])
    ;(chrome.scripting.registerContentScripts as jest.Mock).mockResolvedValue(
      undefined
    )
    granted()
  })

  it('answers true for a granted site when signed in', async () => {
    granted('https://www.infoq.com/*')
    expect(await ask({ origin: 'https://www.infoq.com' })).toEqual({
      success: true,
      autoEnable: true,
    })
  })

  it('answers false for a site that was not granted', async () => {
    expect(await ask({ origin: 'https://www.infoq.com' })).toEqual({
      success: true,
      autoEnable: false,
    })
  })

  // Auto-enabling while signed out would put a "session expired" notice on
  // every page of the site.
  it('answers false when signed out', async () => {
    granted('https://www.infoq.com/*')
    signedInBefore()
    setClerkSession(null)
    expect(await ask({ origin: 'https://www.infoq.com' })).toEqual({
      success: true,
      autoEnable: false,
    })
  })

  // adr-046 Decision 7: the page stays untouched, but the badge says why.
  it('marks the tab "!" when signed out on a granted site', async () => {
    granted('https://www.infoq.com/*')
    signedInBefore()
    setClerkSession(null)
    expect(
      await ask({ origin: 'https://www.infoq.com', frameId: 0, tab: { id: 4 } })
    ).toEqual({ success: true, autoEnable: false })
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({
      tabId: 4,
      text: '!',
    })
    expect(chrome.action.setTitle).toHaveBeenCalledWith({
      tabId: 4,
      title: 'Sign in to use Catglish on this site.',
    })
  })

  it('leaves the badge alone on a site that was not granted', async () => {
    setClerkSession(null)
    await ask({ origin: 'https://www.infoq.com', frameId: 0, tab: { id: 4 } })
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  // The origin comes from Chrome's sender info, never from the message body.
  it('uses the sender origin, not a claimed one', async () => {
    granted('https://www.infoq.com/*')
    expect(
      await ask(
        { origin: 'https://evil.example' },
        { action: 'shouldAutoEnable', origin: 'https://www.infoq.com' }
      )
    ).toEqual({ success: true, autoEnable: false })
  })

  it('falls back to the sender tab URL when origin is absent', async () => {
    granted('https://www.infoq.com/*')
    expect(await ask({ tab: { url: 'https://www.infoq.com/news/1' } })).toEqual(
      { success: true, autoEnable: true }
    )
  })

  it.each([
    ['permissions.onAdded', () => onPermissionsAdded],
    ['permissions.onRemoved', () => onPermissionsRemoved],
    ['runtime.onStartup', () => onStartup],
  ])('reconciles registered scripts on %s', async (_name, get) => {
    granted('https://www.infoq.com/*')

    await get()()

    expect(chrome.scripting.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({ matches: ['https://www.infoq.com/*'] }),
    ])
  })

  const url = 'https://www.infoq.com/articles/foo'
  const site = 'https://www.infoq.com/*'
  const documents = jest.mocked(chrome.scripting.executeScript)
  const messages = jest.mocked(chrome.tabs.sendMessage)
  const registered = jest.mocked(chrome.scripting.getRegisteredContentScripts)
  const registrationId = 'auto-enable:' + site
  const onInstalled = (chrome.runtime.onInstalled.addListener as jest.Mock)
    .mock.calls[1][0] as (details: { reason: string }) => Promise<void>
  const onTabUpdated = (chrome.tabs.onUpdated.addListener as jest.Mock)
    .mock.calls.at(-1)?.[0] as (
      id: number,
      change: chrome.tabs.OnUpdatedInfo,
      tab: Partial<chrome.tabs.Tab>
    ) => Promise<void> | undefined

  const openDocument = (id: number, documentId: string) => {
    const tab = { id, url }
    granted(site)
    jest.mocked(chrome.tabs.query).mockResolvedValue([tab as chrome.tabs.Tab])
    documents.mockResolvedValue([{ frameId: 0, documentId, result: { url } }])
    return tab
  }

  it.each(['missing', 'stale', 'current'])(
    'recovers an already loaded tab with %s registrations and bounds retries',
    async state => {
      jest.useFakeTimers()
      try {
        const tab = openDocument(7, state)
        if (state !== 'missing') {
          registered.mockResolvedValue([
            { id: registrationId, js: state === 'current' ? JS : ['old.js'] },
          ])
        }
        const started = Date.now()
        const times: number[] = []
        messages.mockImplementation(async () => {
          times.push(Date.now() - started)
          throw noReceiverError()
        })

        const startup = onStartup()
        await jest.advanceTimersByTimeAsync(0)
        await onTabUpdated(tab.id, { status: 'complete' }, tab)
        await jest.advanceTimersByTimeAsync(3_000)
        await startup
        await onTabUpdated(tab.id, { status: 'complete' }, tab)

        expect(chrome.tabs.query).toHaveBeenCalledWith({})
        expect(chrome.scripting.unregisterContentScripts).toHaveBeenCalledTimes(
          state === 'stale' ? 1 : 0
        )
        expect(chrome.scripting.registerContentScripts).toHaveBeenCalledTimes(
          state === 'current' ? 0 : 1
        )
        expect(documents).toHaveBeenCalledWith({
          target: { tabId: tab.id, documentIds: [state] },
          files: JS,
        })
        expect(times).toEqual([0, 100, 350, 850, 1850])
        expect(messages.mock.calls).toEqual(
          times.map(() => [
            tab.id,
            { action: 'getLearningModeStatus' },
            { documentId: state },
          ])
        )
      } finally {
        jest.useRealTimers()
      }
    }
  )

  it.each(['during', 'after'])(
    'discovers a navigation completing %s an empty update snapshot',
    async when => {
      const tab = openDocument(8, when)
      const hold = deferred<chrome.scripting.RegisteredContentScript[]>()
      registered.mockReturnValue(hold.promise)
      jest.mocked(chrome.tabs.query).mockResolvedValue([])
      messages.mockResolvedValue({ status: { status: 'ready' } })
      const updating = onInstalled({ reason: 'update' })
      await onTabUpdated(tab.id, { status: 'loading' }, {
        ...tab, status: 'loading',
      })
      if (when === 'during') {
        await onTabUpdated(tab.id, { status: 'complete' }, tab)
      }
      expect(documents).not.toHaveBeenCalled()
      hold.resolve([{ id: registrationId, js: JS }])
      await updating
      if (when === 'after') {
        expect(messages).not.toHaveBeenCalled()
        await onTabUpdated(tab.id, { status: 'complete' }, tab)
      }

      expect(messages).toHaveBeenCalledWith(
        tab.id,
        { action: 'getLearningModeStatus' },
        { documentId: when }
      )
      expect(documents).toHaveBeenCalledTimes(1)
      expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled()
    }
  )

  it.each(['ready', 'off', 'revoked', 'closed', 'replaced', 'message error'])(
    'abandons recovery when the captured document is %s',
    async outcome => {
      const tab = openDocument(9, outcome)
      messages.mockImplementation(async () => {
        if (outcome === 'ready' || outcome === 'off') {
          return { status: { status: outcome } }
        }
        if (outcome === 'revoked') granted()
        if (outcome === 'message error') throw new Error('The message port closed')
        throw noReceiverError()
      })
      if (outcome === 'closed' || outcome === 'replaced') {
        documents.mockRejectedValue(new Error('No document with that ID'))
        documents.mockResolvedValueOnce([
          { frameId: 0, documentId: outcome, result: { url } },
        ])
      }
      await onStartup()

      expect(messages.mock.calls).toEqual([
        [tab.id, { action: 'getLearningModeStatus' }, { documentId: outcome }],
      ])
      expect(documents.mock.calls.slice(1)).toEqual(
        outcome === 'closed' || outcome === 'replaced'
          ? [[{ target: { tabId: tab.id, documentIds: [outcome] }, files: JS }]]
          : []
      )
    }
  )

  // The popup closes under the permission dialog; the page it was opened on
  // is turned on without a second trip to the popup.
  it('turns learning mode on in the active tab of a newly granted site', async () => {
    granted('https://www.infoq.com/*')
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 7, url: 'https://www.infoq.com/articles/foo' },
    ])
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue([
      {
        frameId: 0,
        documentId: 'granted-document',
        result: { url: 'https://www.infoq.com/articles/foo' },
      },
    ])
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      async (_tabId, message) => {
        if (message.action === 'captureGrantActivation')
          return { generation: 3 }
        return message.action === 'getLearningModeStatus'
          ? { status: { status: 'off' } }
          : { success: true }
      }
    )

    await (
      onPermissionsAdded as (p: chrome.permissions.Permissions) => unknown
    )({ origins: ['https://www.infoq.com/*'] })

    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'enxRun', grantGeneration: 3 },
      { documentId: 'granted-document' }
    )
  })

  it.each(['reconciliation', 'access', 'status'])(
    'captures the document and authorization before delayed %s',
    async stage => {
      granted('https://www.infoq.com/*')
      const url = 'https://www.infoq.com/articles/foo'
      const held = deferred<void>()
      const reached = deferred<void>()
      const pause = async () => {
        reached.resolve()
        await held.promise
      }
      ;(chrome.tabs.query as jest.Mock).mockResolvedValue([{ id: 7, url }])
      ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue([
        { frameId: 0, documentId: 'doc-7', result: { url } },
      ])
      if (stage === 'reconciliation') {
        ;(
          chrome.scripting.getRegisteredContentScripts as jest.Mock
        ).mockImplementation(async () => {
          await pause()
          return []
        })
      }
      if (stage === 'access') {
        createClient.mockImplementationOnce(async () => {
          await pause()
          return fakeSessionClient()
        })
      }
      ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
        async (_id, message) => {
          if (message.action === 'captureGrantActivation')
            return { generation: 3 }
          if (message.action === 'getLearningModeStatus' && stage === 'status')
            await pause()
          return { status: { status: 'off' } }
        }
      )
      const done = (
        onPermissionsAdded as (p: chrome.permissions.Permissions) => unknown
      )({ origins: ['https://www.infoq.com/*'] })
      await reached.promise
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
        7,
        { action: 'captureGrantActivation' },
        { documentId: 'doc-7' }
      )
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
        7,
        expect.objectContaining({ action: 'enxRun' }),
        expect.anything()
      )
      held.resolve()
      await done
      expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
        7,
        { action: 'enxRun', grantGeneration: 3 },
        { documentId: 'doc-7' }
      )
    }
  )

  it.each([false, true])(
    'captures another tab while its peer loader is pending (navigation: %s)',
    async navigated => {
      granted('https://www.infoq.com/*')
      const url = 'https://www.infoq.com/articles/foo'
      const pending = deferred<void>()
      const injected = deferred<void>()
      const secondCaptured = deferred<void>()
      ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
        { id: 7, url },
        { id: 8, url },
      ])
      ;(chrome.scripting.executeScript as jest.Mock).mockImplementation(
        async ({ target, files }) => {
          if (files) {
            injected.resolve()
            await pending.promise
          }
          return [
            { frameId: 0, documentId: `doc-${target.tabId}`, result: { url } },
          ]
        }
      )
      let attempts = 0
      ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
        async (id, message) => {
          if (message.action === 'captureGrantActivation') {
            if (id === 8) secondCaptured.resolve()
            else if (++attempts <= 2 || navigated) throw noReceiverError()
            return { generation: 3 }
          }
          return { status: { status: 'off' } }
        }
      )
      const done = (
        onPermissionsAdded as (p: chrome.permissions.Permissions) => unknown
      )({ origins: ['https://www.infoq.com/*'] })
      await Promise.all([injected.promise, secondCaptured.promise])
      expect(chrome.scripting.registerContentScripts).not.toHaveBeenCalled()
      pending.resolve()
      await done
      const scriptCalls = (
        chrome.scripting.executeScript as jest.Mock
      ).mock.calls.map(([request]) => request)
      const loaderIndex = scriptCalls.findIndex(request => request.files)
      expect(scriptCalls[loaderIndex - 1]).toMatchObject({
        target: { tabId: 7, documentIds: ['doc-7'] },
        args: ['set', expect.any(String)],
      })
      expect(scriptCalls[loaderIndex + 1]).toMatchObject({
        target: { tabId: 7, documentIds: ['doc-7'] },
        args: ['cancel', scriptCalls[loaderIndex - 1].args[1]],
      })
      expect(
        (chrome.tabs.sendMessage as jest.Mock).mock.calls.every(
          ([id, , target]) => target.documentId === `doc-${id}`
        )
      ).toBe(true)
      expect(chrome.scripting.executeScript).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: 7, documentIds: ['doc-7'] },
          files: JS,
        })
      )
      const activations = (
        chrome.tabs.sendMessage as jest.Mock
      ).mock.calls.filter(([, message]) => message.action === 'enxRun')
      expect(activations.map(([id]) => id).sort()).toEqual(
        navigated ? [8] : [7, 8]
      )
      for (const [id, , target] of activations)
        expect(target).toEqual({ documentId: `doc-${id}` })
    }
  )
})

// ADR-069 Decision 1: the review list is a plain GET that carries no page
// text.
describe('handleGetReviewWords', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    mockSignedInWorker()
  })

  const calls = () =>
    (global.fetch as jest.Mock).mock.calls.map(([url, init]) => ({
      url,
      method: init.method,
      body: init.body,
    }))

  it('GETs the review list with no body and hands the list on as received', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(200, [['cat', 3]])
    )

    expect(await handleGetReviewWords()).toEqual({
      success: true,
      reviewWords: [['cat', 3]],
    })
    expect(calls()).toEqual([
      {
        url: 'http://localhost:8090/api/me/review-words',
        method: 'GET',
        body: undefined,
      },
    ])
  })

  it('answers the getReviewWords message from a content script', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(jsonResponse(200, []))

    const response = await new Promise(resolve =>
      onMessageListener({ type: 'getReviewWords' }, { tab: { id: 1 } }, resolve)
    )

    expect(response).toEqual({ success: true, reviewWords: [] })
  })

  it('no longer answers the paragraph-init getWords message', async () => {
    const response = await new Promise(resolve =>
      onMessageListener(
        { type: 'getWords', paragraph: 'hello world' },
        { tab: { id: 1 } },
        resolve
      )
    )

    expect(response).toMatchObject({ success: false })
    expect(global.fetch).not.toHaveBeenCalled()
  })

  // ADR-060 Decision 4: the content script's retry waits Retry-After.
  it("passes a rate-limit 429's code and Retry-After to the content script", async () => {
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(
        429,
        {
          success: false,
          code: 'too_many_requests',
          message: 'Too many requests.',
        },
        false,
        { 'Retry-After': '2' }
      )
    )

    expect(await handleGetReviewWords()).toEqual({
      success: false,
      error: 'Too many requests.',
      status: 429,
      code: 'too_many_requests',
      retryAfterMs: 2000,
    })
  })
})

// adr-046: the toolbar badge, per tab.
describe('background learning-mode badge (adr-046)', () => {
  const listener = onMessageListener
  // Captured at collection time, before any beforeEach resetAllMocks().
  const onTabUpdated = (chrome.tabs.onUpdated.addListener as jest.Mock).mock
    .calls[0]?.[0] as (
    tabId: number,
    changeInfo: chrome.tabs.OnUpdatedInfo
  ) => void

  const send = (request: unknown, sender: unknown) =>
    new Promise<Record<string, unknown>>(resolve => {
      listener(request, sender, resolve as (r: unknown) => void)
    })

  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      name: 'Catglish',
    })
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: true,
    })
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
  })

  it('sets the badge on the sending tab', async () => {
    const response = await send(
      { type: 'learningModeStatus', status: { status: 'processing' } },
      { tab: { id: 9 }, frameId: 0 }
    )
    expect(response).toMatchObject({ success: true })
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({
      tabId: 9,
      text: '…',
    })
  })

  it.each([
    ['a subframe', { tab: { id: 9 }, frameId: 3 }],
    ['a sender without a tab', { frameId: 0 }],
  ])('ignores a status from %s', async (_name, sender) => {
    const response = await send(
      { type: 'learningModeStatus', status: { status: 'ready' } },
      sender
    )
    expect(response).toMatchObject({ success: false })
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it('ignores an unknown status', async () => {
    const response = await send(
      { type: 'learningModeStatus', status: { status: 'bogus' } },
      { tab: { id: 9 }, frameId: 0 }
    )
    expect(response).toMatchObject({ success: false })
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it('asks the page to show the pin hint when ready and unpinned', async () => {
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: false,
    })
    expect(
      await send(
        { type: 'learningModeStatus', status: { status: 'ready' } },
        { tab: { id: 9 }, frameId: 0 }
      )
    ).toEqual({ success: true, showPinHint: true })
  })

  it('does not ask about pinning before the article is ready', async () => {
    ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({
      isOnToolbar: false,
    })
    expect(
      await send(
        { type: 'learningModeStatus', status: { status: 'processing' } },
        { tab: { id: 9 }, frameId: 0 }
      )
    ).toEqual({ success: true, showPinHint: false })
  })

  it('records "Don\'t show again"', async () => {
    await send({ type: 'pinHintDismissed' }, { tab: { id: 9 }, frameId: 0 })
    expect(chrome.storage.local.set).toHaveBeenCalledWith({
      'enx-pin-hint': { shown: 0, dismissed: true },
    })
  })

  it('clears the tab badge when the tab starts loading a page', async () => {
    ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
      new Error('Receiving end does not exist')
    )
    onTabUpdated(9, { status: 'loading' })
    await Promise.resolve()
    await Promise.resolve()
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({
      tabId: 9,
      text: '',
    })
  })

  it('leaves the badge alone on other tab updates', () => {
    onTabUpdated(9, { status: 'complete' })
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  // ADR-088 Decision 3: in-page SPA navigations fire loading; the badge must
  // end on for both orders of reset vs the content script's ready report.
  describe('SPA in-page navigation badge ordering (ADR-088)', () => {
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }

    it('ends on when the ready report arrives before the loading reset', async () => {
      ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
      await send(
        { type: 'learningModeStatus', status: { status: 'ready' } },
        { tab: { id: 9 }, frameId: 0 }
      )
      ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({
        status: { status: 'ready' },
      })
      onTabUpdated(9, { status: 'loading' })
      await flush()
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({
        tabId: 9,
        text: '✓',
      })
    })

    it('ends on when the loading reset arrives before the ready report', async () => {
      ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
      ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({
        status: { status: 'off' },
      })
      onTabUpdated(9, { status: 'loading' })
      await flush()
      await send(
        { type: 'learningModeStatus', status: { status: 'ready' } },
        { tab: { id: 9 }, frameId: 0 }
      )
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({
        tabId: 9,
        text: '✓',
      })
    })

    it('drops a delayed reply when a newer off report arrives meanwhile', async () => {
      ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
      let reply!: (value: unknown) => void
      ;(chrome.tabs.sendMessage as jest.Mock).mockReturnValue(
        new Promise(resolve => {
          reply = resolve
        })
      )
      onTabUpdated(9, { status: 'loading' })
      await flush()
      await send(
        { type: 'learningModeStatus', status: { status: 'off' } },
        { tab: { id: 9 }, frameId: 0 }
      )
      reply({ status: { status: 'ready' } })
      await flush()
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({
        tabId: 9,
        text: '',
      })
    })

    it('drops the stale reply when a second loading reset arrives meanwhile', async () => {
      ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
      let replyFirst!: (value: unknown) => void
      ;(chrome.tabs.sendMessage as jest.Mock)
        .mockReturnValueOnce(
          new Promise(resolve => {
            replyFirst = resolve
          })
        )
        .mockRejectedValueOnce(new Error('Receiving end does not exist'))
      onTabUpdated(9, { status: 'loading' })
      await flush()
      onTabUpdated(9, { status: 'loading' })
      await flush()
      replyFirst({ status: { status: 'ready' } })
      await flush()
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({
        tabId: 9,
        text: '',
      })
    })

    it('stays cleared after a full navigation until the new page reports', async () => {
      ;(chrome.action.setBadgeText as jest.Mock).mockResolvedValue(undefined)
      await send(
        { type: 'learningModeStatus', status: { status: 'ready' } },
        { tab: { id: 9 }, frameId: 0 }
      )
      ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
        new Error('Receiving end does not exist')
      )
      onTabUpdated(9, { status: 'loading' })
      await flush()
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({
        tabId: 9,
        text: '',
      })
    })
  })
})

// ADR-050: the Side Panel only ever exists as a tab-specific panel, and
// everything it shows is keyed by the tab it belongs to.
describe('background tab-scoped Side Panel (ADR-050)', () => {
  const listener = onMessageListener
  // Captured at collection time, before any beforeEach resetAllMocks().
  const onTabRemoved = (chrome.tabs.onRemoved.addListener as jest.Mock).mock
    .calls[0]?.[0] as (tabId: number) => void
  const onMenuClicked = (chrome.contextMenus.onClicked.addListener as jest.Mock)
    .mock.calls[0]?.[0] as (
    info: { menuItemId: string },
    tab?: { id?: number; windowId?: number }
  ) => void
  const globalSetOptionsCalls = (
    chrome.sidePanel.setOptions as jest.Mock
  ).mock.calls.slice()

  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.storage.session.remove as jest.Mock).mockResolvedValue(undefined)
  })

  it('disables the window-wide panel when the service worker starts', () => {
    expect(globalSetOptionsCalls).toContainEqual([{ enabled: false }])
  })

  it("opens the clicked tab's own panel from the toolbar-icon menu, synchronously", () => {
    ;(chrome.sidePanel.setOptions as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.sidePanel.open as jest.Mock).mockResolvedValue(undefined)

    onMenuClicked(
      { menuItemId: 'enx-open-sentence-panel' },
      { id: 7, windowId: 3 }
    )

    // No await before this point: open() must already have been called,
    // inside the menu click's user gesture.
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 7,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 7 })
  })

  it('ignores other menu items and menu clicks without a tab', () => {
    onMenuClicked({ menuItemId: 'something-else' }, { id: 7 })
    onMenuClicked({ menuItemId: 'enx-open-sentence-panel' }, undefined)
    expect(chrome.sidePanel.open).not.toHaveBeenCalled()
  })

  it("mirrors a page word lookup into the sending tab's key", async () => {
    const ecp = { English: 'great', Chinese: 'adj. 很好的' }
    const response = await new Promise(resolve => {
      listener(
        { type: 'recordPageWordLookup', word: 'great', ecp },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true })
    expect(chrome.storage.session.set).toHaveBeenCalledWith({
      'enx-latest-page-word:7': expect.objectContaining({
        word: 'great',
        ecp,
        eventId: expect.any(String),
      }),
    })
  })

  it.each([
    ['stores the re-read mark', true],
    ['stores no mark on a counted lookup', undefined],
  ])('%s with the page word lookup', async (_name, reread) => {
    await new Promise(resolve => {
      listener(
        {
          type: 'recordPageWordLookup',
          word: 'great',
          ecp: { English: 'great' },
          reread,
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    const [items] = (chrome.storage.session.set as jest.Mock).mock.calls.at(-1)
    expect(items['enx-latest-page-word:7'].reread).toBe(reread)
  })

  it('answers the assumed explanation language', async () => {
    const response = await new Promise(resolve => {
      listener({ type: 'getExplanationLanguage' }, { tab: { id: 7 } }, resolve)
    })

    expect(response).toEqual({ success: true, explanationLanguage: 'zh-Hans' })
  })

  it('drops a page word lookup from a sender without a tab', async () => {
    const response = await new Promise(resolve => {
      listener(
        {
          type: 'recordPageWordLookup',
          word: 'great',
          ecp: { English: 'great' },
        },
        {},
        resolve
      )
    })

    expect(response).toMatchObject({ success: false })
    expect(chrome.storage.session.set).not.toHaveBeenCalled()
  })

  it("forgets a closed tab's panel state", async () => {
    expect(onTabRemoved).toBeDefined()
    const removeHistory = jest.fn(async () => undefined)
    await clearTabSidePanelSession(7, {
      requestLock: async (_name, callback) => callback(),
      storage: {
        get: async () => undefined,
        set: async () => undefined,
        remove: removeHistory,
      },
    })
    expect(chrome.storage.session.remove).toHaveBeenCalledWith([
      'enx-pending-sentence:7',
      'enx-latest-page-word:7',
    ])
    expect(removeHistory).toHaveBeenCalledWith(panelHistoryKey(7))
  })

  it('waits for a held panel-history lock before removing history', async () => {
    const fake = createFakePanelHistoryDeps()
    const lockName = panelHistoryKey(7)
    fake.bag[lockName] = {
      entries: [
        {
          kind: 'sentence',
          id: 'sentence',
          sentence: 'Cats.',
          clickedWord: '',
          status: 'loaded',
          chinese: 'Cats.',
          errorMessage: '',
          words: [],
          source: sentenceSource('Cats.'),
          sourceClaimOrder: 1,
        },
      ],
      cleared: null,
      nextToken: 0,
      claimedSentenceEventIds: [],
      claimedPageWordEventIds: [],
      clearGeneration: 0,
    }

    let release!: () => void
    const hold = new Promise<void>(resolve => {
      release = resolve
    })
    const holder = fake.requestLock(lockName, async () => {
      await hold
    })

    let clearedHistory = false
    const clearing = clearTabSidePanelSession(7, {
      requestLock: fake.requestLock,
      storage: {
        get: fake.storage.get,
        set: fake.storage.set,
        remove: async key => {
          clearedHistory = true
          await fake.storage.remove(key)
        },
      },
    })

    await Promise.resolve()
    expect(clearedHistory).toBe(false)
    expect(fake.bag[lockName]).toBeDefined()

    release()
    await holder
    await clearing
    expect(clearedHistory).toBe(true)
    expect(fake.bag[lockName]).toBeUndefined()
  })
})

// ADR-047 Decision 1: install opens, or switches back to, /welcome.
describe('background onInstalled opens /welcome (ADR-047)', () => {
  // Captured at collection time, before any beforeEach resetAllMocks().
  const onInstalled = (chrome.runtime.onInstalled.addListener as jest.Mock).mock
    .calls[0][0] as (details: { reason: string }) => Promise<void>

  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    setClerkSession('clerk-session-jwt')
    ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.tabs.create as jest.Mock).mockResolvedValue({ id: 5 })
    ;(chrome.tabs.update as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.windows.update as jest.Mock).mockResolvedValue(undefined)
  })

  it('opens /welcome?src=install on install when no /welcome tab is open', async () => {
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([])
    await onInstalled({ reason: 'install' })
    expect(chrome.tabs.query).toHaveBeenCalledWith({
      url: 'http://localhost:3000/welcome*',
    })
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'http://localhost:3000/welcome?src=install',
    })
  })

  it('switches back to the open /welcome tab without opening another', async () => {
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 11, windowId: 3, url: 'http://localhost:3000/welcome' },
    ])
    await onInstalled({ reason: 'install' })
    expect(chrome.tabs.create).not.toHaveBeenCalled()
    expect(chrome.tabs.update).toHaveBeenCalledWith(11, { active: true })
    expect(chrome.windows.update).toHaveBeenCalledWith(3, { focused: true })
  })

  it('opens nothing on update', async () => {
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([])
    await onInstalled({ reason: 'update' })
    expect(chrome.tabs.create).not.toHaveBeenCalled()
    expect(chrome.tabs.update).not.toHaveBeenCalled()
  })
})

// #230: the toggle itself is learningModeCommand.ts; this only checks the
// worker hands it the shortcut's tab.
describe('background learning mode shortcut', () => {
  const onCommand = (chrome.commands.onCommand.addListener as jest.Mock).mock
    .calls[0]?.[0] as (command: string, tab?: { id?: number }) => Promise<void>

  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    setClerkSession('clerk-session-jwt')
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({ action: {} })
    jest.mocked(chrome.scripting.executeScript).mockResolvedValue([activationTop])
  })

  it('turns learning mode on in the top frame of the shortcut tab', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      async (_tab, message) =>
        message.action === 'getLearningModeStatus'
          ? { status: { status: 'off' } }
          : { success: true }
    )
    await onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      9, expect.objectContaining({ action: 'activateLearningMode' }),
      { documentId: activationTop.documentId }
    )
  })

  it('turns learning mode off on the shortcut tab when it is on', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(
      async (_tab, message) =>
        message.action === 'getLearningModeStatus'
          ? { status: { status: 'ready' } }
          : undefined
    )

    await onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })

    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ action: 'enxStop' }),
      { documentId: activationTop.documentId }
    )
  })

  it('leaves the badge alone when the shortcut cannot identify a restricted page', async () => {
    jest.mocked(chrome.scripting.executeScript).mockRejectedValue(new Error('Cannot access a chrome:// URL'))

    await onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })

    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it('clears the shortcut badge when injection is blocked on a verified document', async () => {
    jest.mocked(chrome.tabs.sendMessage)
      .mockResolvedValueOnce({ status: { status: 'off' } })
      .mockRejectedValueOnce(noReceiverError())
    jest.mocked(chrome.scripting.executeScript).mockImplementation(async request => {
      if (request.target.documentIds) throw new Error('Cannot inject into this document')
      return [activationTop]
    })

    await onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })

    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1)
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 9, text: '' })
  })

  it.each(['status', 'access'])('ignores a press across navigation during %s', async preflight => {
    const reached = deferred<void>()
    const resume = deferred<void>()
    async function hold() {
      reached.resolve()
      await resume.promise
    }
    if (preflight === 'access') {
      jest.mocked(chrome.storage.local.get).mockResolvedValue({ 'enx-ever-signed-in': true })
      createClient.mockImplementationOnce(async () => {
        await hold()
        return fakeSessionClient(() => null)
      })
    }
    jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => {
      if (message.action !== 'getLearningModeStatus') return { success: false }
      if (preflight === 'status') await hold()
      return { status: { status: preflight === 'status' ? 'ready' : 'off' } }
    })
    const press = onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
    await reached.promise
    onActivationTabUpdated(9, { url: 'https://example.com/next' }, { id: 9 } as chrome.tabs.Tab)
    resume.resolve()
    await press
    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it('leaves a processing popup activation current', async () => {
    const run = deferred<{ success: boolean }>()
    const started = deferred<void>()
    jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => {
      if (message.action === 'getLearningModeStatus') return { status: { status: 'processing' } }
      if (message.action === 'validateEnxRun') return { currentness: 'current' }
      started.resolve()
      return run.promise
    })
    const popup = captureLearningModeAction({ tabId: 9 }, sendActivationMessage)
    const finished = popup.complete()
    await started.promise
    await onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
    run.resolve({ success: true })
    await finished
    expect(await popup.publication()).toMatchObject({ kind: 'success', eligibility: 'document' })
    expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  })

  it.each([false, true])('publishes transport failure only for the original document (navigated: %s)', async navigated => {
    const restore = deferred<{ status: { status: 'ready' } }>()
    const restoring = deferred<void>()
    const started = deferred<void>()
    const fail = deferred<void>()
    let restoringRequested = false
    jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => {
      if (message.action !== 'getLearningModeStatus') {
        started.resolve()
        await fail.promise
        throw new Error('Message port closed')
      }
      if (restoringRequested) return { status: { status: 'off' } }
      restoringRequested = true
      restoring.resolve()
      return restore.promise
    })
    onActivationTabUpdated(9, { status: 'loading' }, { id: 9 } as chrome.tabs.Tab)
    await restoring.promise
    const press = onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
    await started.promise
    if (navigated) onActivationTabUpdated(9, { url: 'https://example.com/next' }, { id: 9 } as chrome.tabs.Tab)
    fail.resolve()
    await press
    restore.resolve({ status: { status: 'ready' } })
    await new Promise(resolve => setTimeout(resolve, 0))
    if (navigated) expect(chrome.action.setBadgeText).not.toHaveBeenCalledWith({ tabId: 9, text: '!' })
    else expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 9, text: '!' })
  })

  const pauseShortcutProbe = (
    pauseAtCall: number,
    state: ReturnType<typeof createActivationState>
  ) => {
    const observed = deferred<ReturnType<typeof state.top>>()
    const probe = deferred<chrome.scripting.InjectionResult[]>()
    let probeCalls = 0
    jest.mocked(chrome.scripting.executeScript).mockImplementation(async () => {
      probeCalls += 1
      if (probeCalls === pauseAtCall) {
        observed.resolve(state.top())
        return probe.promise
      }
      return [state.top()]
    })
    return { observed, probe }
  }

  const expectShortcutBadge = (mode: 'stale' | 'unchanged') => {
    if (mode === 'stale') expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
    else expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 9, text: '!' })
  }

  const configureShortcutBadgeBranch = (
    branch: 'activation' | 'signed-out',
    pause?: () => Promise<void>
  ) => {
    if (branch === 'signed-out') {
      jest.mocked(chrome.storage.local.get).mockResolvedValue({
        'enx-ever-signed-in': true,
      })
      setClerkSession(null)
      if (pause) {
        createClient.mockImplementationOnce(async () => {
          await pause()
          return fakeSessionClient(() => null)
        })
      }
      jest.mocked(chrome.tabs.sendMessage).mockResolvedValue({
        status: { status: 'off' },
      })
      return
    }
    jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => {
      if (message.action === 'getLearningModeStatus') {
        return { status: { status: 'off' } }
      }
      if (pause) await pause()
      throw new Error('Message port closed')
    })
  }

  it.each([
    ['activation', 'stale', 4],
    ['activation', 'unchanged', 4],
    ['signed-out', 'stale', 3],
    ['signed-out', 'unchanged', 3],
  ] as const)(
    'validates shortcut %s badge publication after waiting on a newer lookup (%s)',
    async (branch, mode, pauseAtCall) => {
      const state = createActivationState()
      const { observed, probe } = pauseShortcutProbe(pauseAtCall, state)
      configureShortcutBadgeBranch(branch)

      const press = onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
      const snapshot = await observed.promise

      const newerTabs = deferred<chrome.tabs.Tab[]>()
      jest.mocked(chrome.tabs.query).mockReturnValueOnce(newerTabs.promise)
      const newer = captureLearningModeAction({}, sendActivationMessage)

      probe.resolve([snapshot])
      for (let i = 0; i < 10; i += 1) await Promise.resolve()
      if (mode === 'stale') state.advanceOwner()
      newerTabs.resolve([{ id: 10 } as chrome.tabs.Tab])
      await newer.discovery
      await press

      expectShortcutBadge(mode)
    }
  )

  const startPausedShortcutBadge = async (branch: 'activation' | 'signed-out') => {
    const state = createActivationState()
    jest.mocked(chrome.scripting.executeScript).mockImplementation(async () => [
      state.top(),
    ])
    const reached = deferred<void>()
    const resume = deferred<void>()
    configureShortcutBadgeBranch(branch, async () => {
      reached.resolve()
      await resume.promise
    })
    const press = onCommand(TOGGLE_LEARNING_MODE_COMMAND, { id: 9 })
    await reached.promise
    return { state, resume, press }
  }

  it.each([
    ['activation', 'stale'],
    ['activation', 'unchanged'],
    ['signed-out', 'stale'],
    ['signed-out', 'unchanged'],
  ] as const)(
    'validates shortcut %s badge write after deferred work with %s evidence',
    async (branch, mode) => {
      const { state, resume, press } = await startPausedShortcutBadge(branch)
      if (mode === 'stale') state.advanceOwner()
      resume.resolve()
      await press

      expectShortcutBadge(mode)
    }
  )

  it.each(['activation', 'signed-out'] as const)(
    'publishes the shortcut %s badge before the popup opening tab lookup resolves',
    async branch => {
      const { resume, press } = await startPausedShortcutBadge(branch)

      const popupLookup = deferred<chrome.tabs.Tab[]>()
      jest.mocked(chrome.tabs.query).mockReturnValueOnce(popupLookup.promise)
      const popupTarget = createPopupLearningModeTarget(sendActivationMessage)
      const status = popupTarget.observe().status()

      resume.resolve()
      await press
      expectShortcutBadge('unchanged')

      popupLookup.resolve([{ id: 10, windowId: 2 } as chrome.tabs.Tab])
      await expect(status).resolves.toEqual({ status: 'off' })
    }
  )
})

// #903: the catch-all log names the message type alone. Bodies carry page text
// (translateSentence, openSentencePanel), which stays out of the worker console.
describe('background message log', () => {
  it('logs only the message type, never the page text in its body', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})

    onMessageListener(
      {
        type: 'translateSentence',
        sentence: 'A private sentence about Mr. Darcy.',
      },
      { tab: { id: 1 } },
      () => {}
    )

    const received = log.mock.calls.find(
      ([first]) => first === 'Background received message:'
    )
    expect(received).toEqual([
      'Background received message:',
      'translateSentence',
    ])
  })
})

// ADR-089: mirrored side panel across both tabs of a Chrome Split View.
describe('background Split View shared side panel (ADR-089)', () => {
  const listener = onMessageListener
  const onMenuClicked = (chrome.contextMenus.onClicked.addListener as jest.Mock)
    .mock.calls[0]?.[0] as (
    info: { menuItemId: string },
    tab?: { id?: number; windowId?: number; splitViewId?: number }
  ) => void
  const onSplitUpdated = (chrome.tabs.onUpdated.addListener as jest.Mock).mock
    .calls[1]?.[0] as (
    tabId: number,
    changeInfo: { splitViewId?: number },
    tab: { windowId?: number }
  ) => void
  const onSplitRemoved = (chrome.tabs.onRemoved.addListener as jest.Mock).mock
    .calls[1]?.[0] as (
    tabId: number,
    removeInfo: { windowId: number; isWindowClosing: boolean }
  ) => void
  const onPanelClosed = (chrome.sidePanel.onClosed.addListener as jest.Mock)
    .mock.calls[0]?.[0] as (info: {
    tabId?: number
    windowId: number
    path: string
  }) => void

  // Tracks the last setOptions per tab so getOptions mirrors Chrome.
  const optionsByTab = new Map<number, { path?: string; enabled?: boolean }>()

  const installOptionsTracking = () => {
    optionsByTab.clear()
    ;(chrome.sidePanel.setOptions as jest.Mock).mockImplementation(
      async (opts: { tabId?: number; path?: string; enabled?: boolean }) => {
        if (opts.tabId === undefined) return
        const prev = optionsByTab.get(opts.tabId) ?? {}
        optionsByTab.set(opts.tabId, {
          path: opts.path !== undefined ? opts.path : prev.path,
          enabled: opts.enabled !== undefined ? opts.enabled : prev.enabled,
        })
      }
    )
    ;(chrome.sidePanel.getOptions as jest.Mock).mockImplementation(
      async (opts: { tabId: number }) => optionsByTab.get(opts.tabId) ?? {}
    )
    ;(chrome.sidePanel.open as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.sidePanel.close as jest.Mock).mockResolvedValue(undefined)
  }

  const flush = () => new Promise(resolve => setTimeout(resolve, 0))

  beforeEach(() => {
    jest.resetAllMocks()
    resetSplitPartnerCache()
    installOptionsTracking()
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.storage.session.remove as jest.Mock).mockResolvedValue(undefined)
  })

  it('opens owner and partner from the context menu with a cached split', () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])

    onMenuClicked(
      { menuItemId: 'enx-open-sentence-panel' },
      { id: 7, windowId: 1, splitViewId: 50 }
    )

    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 7,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 8,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 7 })
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 8 })
  })

  it('opens owner and partner from openSentencePanel before any await', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    const calls: string[] = []
    ;(chrome.sidePanel.open as jest.Mock).mockImplementation(
      async (opts: { tabId: number }) => {
        calls.push(`open:${opts.tabId}`)
      }
    )
    ;(chrome.storage.session.set as jest.Mock).mockImplementation(async () => {
      calls.push('storage.session.set')
    })

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7, splitViewId: 50 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(calls.slice(0, 3)).toEqual([
      'open:7',
      'open:8',
      'storage.session.set',
    ])
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 8,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
  })

  it('cold-starts the owner sync, then tries the partner once the cache builds', async () => {
    let resolveQuery!: (
      tabs: Array<{ id: number; windowId: number; splitViewId: number }>
    ) => void
    const queryPending = new Promise<
      Array<{ id: number; windowId: number; splitViewId: number }>
    >(resolve => {
      resolveQuery = resolve
    })
    void startSplitPartnerCache(() => queryPending)

    onMenuClicked(
      { menuItemId: 'enx-open-sentence-panel' },
      { id: 7, windowId: 1, splitViewId: 50 }
    )

    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 7 })
    expect(chrome.sidePanel.open).not.toHaveBeenCalledWith({ tabId: 8 })

    resolveQuery([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    await flush()

    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 8,
      path: 'sidepanel.html?tabId=7',
      enabled: true,
    })
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 8 })
  })

  it('logs a refused cold-start partner open without failing the owner', async () => {
    let resolveQuery!: (
      tabs: Array<{ id: number; windowId: number; splitViewId: number }>
    ) => void
    const queryPending = new Promise<
      Array<{ id: number; windowId: number; splitViewId: number }>
    >(resolve => {
      resolveQuery = resolve
    })
    void startSplitPartnerCache(() => queryPending)
    ;(chrome.sidePanel.open as jest.Mock).mockImplementation(
      async (opts: { tabId: number }) => {
        if (opts.tabId === 8) throw new Error('user gesture')
      }
    )
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    onMenuClicked(
      { menuItemId: 'enx-open-sentence-panel' },
      { id: 7, windowId: 1, splitViewId: 50 }
    )
    resolveQuery([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    await flush()

    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('moves ownership when openSentencePanel comes from the mirror tab', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    // Old pair: both registered under owner 7.
    optionsByTab.set(7, { path: 'sidepanel.html?tabId=7', enabled: true })
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })

    const response = await new Promise(resolve => {
      listener(
        {
          type: 'openSentencePanel',
          word: 'hello',
          sentence: 'Hello from the mirror.',
        },
        { tab: { id: 8, splitViewId: 50 } },
        resolve
      )
    })

    expect(response).toEqual({ success: true, panelOpened: true })
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 8,
      path: 'sidepanel.html?tabId=8',
      enabled: true,
    })
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 7,
      path: 'sidepanel.html?tabId=8',
      enabled: true,
    })
    expect(chrome.storage.session.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'enx-pending-sentence:8': expect.objectContaining({
          sentence: 'Hello from the mirror.',
        }),
      })
    )

    // Old panels' onClosed (path still naming owner 7) must not tear down
    // the new registrations.
    await onPanelClosed({
      tabId: 7,
      windowId: 1,
      path: 'sidepanel.html?tabId=7',
    })
    await onPanelClosed({
      tabId: 8,
      windowId: 1,
      path: 'sidepanel.html?tabId=7',
    })
    await flush()

    expect(optionsByTab.get(7)?.enabled).toBe(true)
    expect(optionsByTab.get(7)?.path).toBe('sidepanel.html?tabId=8')
    expect(optionsByTab.get(8)?.enabled).toBe(true)
    expect(optionsByTab.get(8)?.path).toBe('sidepanel.html?tabId=8')
    expect(chrome.sidePanel.close).not.toHaveBeenCalled()
  })

  it('closes the other side once on a user onClosed', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    optionsByTab.set(7, { path: 'sidepanel.html?tabId=7', enabled: true })
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })

    await onPanelClosed({
      tabId: 7,
      windowId: 1,
      path: 'sidepanel.html?tabId=7',
    })
    await flush()

    expect(optionsByTab.get(8)?.enabled).toBe(false)
    expect(chrome.sidePanel.close).toHaveBeenCalledWith({ tabId: 8 })

    // The resulting onClosed on the disabled partner does nothing.
    ;(chrome.sidePanel.close as jest.Mock).mockClear()
    await onPanelClosed({
      tabId: 8,
      windowId: 1,
      path: 'sidepanel.html?tabId=7',
    })
    await flush()
    expect(chrome.sidePanel.close).not.toHaveBeenCalled()
  })

  it('disables the mirror when either tab unsplits', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    optionsByTab.set(7, { path: 'sidepanel.html?tabId=7', enabled: true })
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })

    onSplitUpdated(8, { splitViewId: undefined }, { windowId: 1 })
    await flush()

    expect(optionsByTab.get(8)?.enabled).toBe(false)
    expect(chrome.sidePanel.close).toHaveBeenCalledWith({ tabId: 8 })
    expect(optionsByTab.get(7)?.enabled).toBe(true)
  })

  it('finds a stale mirror after restart when the owner unsplits', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: -1 },
      { id: 8, windowId: 1, splitViewId: -1 },
    ])
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 7, windowId: 1 },
      { id: 8, windowId: 1 },
    ])
    onSplitUpdated(7, { splitViewId: -1 }, { windowId: 1 })
    await flush()
    expect(optionsByTab.get(8)?.enabled).toBe(false)
  })

  it('disables the mirror when the owning tab closes', async () => {
    applySplitPartnerTabs([
      { id: 7, windowId: 1, splitViewId: 50 },
      { id: 8, windowId: 1, splitViewId: 50 },
    ])
    optionsByTab.set(7, { path: 'sidepanel.html?tabId=7', enabled: true })
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 8, windowId: 1 },
    ])

    onSplitRemoved(7, { windowId: 1, isWindowClosing: false })
    await flush()

    expect(optionsByTab.get(8)?.enabled).toBe(false)
  })

  it('after a worker restart, checks the window tabs when the owner closes', async () => {
    // Simulate restart: no former partner in the cache, so cleanup queries
    // the closed tab's window.
    resetSplitPartnerCache()
    optionsByTab.set(8, { path: 'sidepanel.html?tabId=7', enabled: true })
    ;(chrome.tabs.query as jest.Mock).mockResolvedValue([
      { id: 8, windowId: 1 },
      { id: 9, windowId: 1 },
    ])

    onSplitRemoved(7, { windowId: 1, isWindowClosing: false })
    await flush()

    expect(chrome.tabs.query).toHaveBeenCalledWith({ windowId: 1 })
    expect(optionsByTab.get(8)?.enabled).toBe(false)
  })
})

describe('background onMessage / openOptionsPage', () => {
  it('opens the extension options from a content-script message', async () => {
    chrome.runtime.openOptionsPage = jest.fn().mockResolvedValue(undefined)
    const response = await new Promise(resolve => {
      onMessageListener({ type: 'openOptionsPage' }, {}, resolve)
    })
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1)
    expect(response).toEqual({ success: true })
  })
})

// ADR-052: popup stats card — GET_POPUP_SUMMARY.
describe('handleGetPopupSummary', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    mockSignedInWorker()
  })

  const overview = {
    week: { wordsRead: 1237 },
    vocab: { total: 42, mastered: 7 },
  }
  const billingMe = {
    success: true,
    subscription: { status: 'active', plan: 'pro', currentPeriodEnd: 0 },
    credits: {
      subscriptionBalance: 5,
      topupBalance: 0,
      trialBalance: 0,
      trialExpiresAt: null,
      lowBalanceThreshold: 20,
    },
  }

  it('queries overview with the local date and returns both halves', async () => {
    // Local 2026-06-15 20:00 (TZ pinned to Los Angeles in jest.globalSetup.js)
    // is already 2026-06-16 in UTC.
    const now = new Date(2026, 5, 15, 20, 0, 0)
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/api/stats/overview')) {
        return jsonResponse(200, overview)
      }
      return jsonResponse(200, billingMe)
    })

    expect(await handleGetPopupSummary(now)).toEqual({
      stats: {
        wordsReadThisWeek: 1237,
        vocabTotal: 42,
        vocabMastered: 7,
      },
      billing: {
        subscriptionBalance: 5,
        topupBalance: 0,
        trialBalance: 0,
        trialExpiresAt: null,
        betaBalance: 0,
        betaExpiresAt: null,
        subscriptionStatus: 'active',
        lowBalanceThreshold: 20,
      },
    })

    const urls = (global.fetch as jest.Mock).mock.calls.map(([url]) =>
      String(url)
    )
    expect(urls).toContain(
      'http://localhost:8090/api/stats/overview?date=2026-06-15'
    )
    expect(urls).toContain('http://localhost:8090/api/billing/me')
  })

  it('keeps the other half when stats fails', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/api/stats/overview')) {
        return jsonResponse(500, { success: false, message: 'down' })
      }
      return jsonResponse(200, billingMe)
    })

    expect(await handleGetPopupSummary(new Date(2026, 0, 1))).toEqual({
      stats: null,
      billing: {
        subscriptionBalance: 5,
        topupBalance: 0,
        trialBalance: 0,
        trialExpiresAt: null,
        betaBalance: 0,
        betaExpiresAt: null,
        subscriptionStatus: 'active',
        lowBalanceThreshold: 20,
      },
    })
  })

  it('keeps the other half when billing fails', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/api/billing/me')) {
        return jsonResponse(503, {
          success: false,
          message: 'Billing information is unavailable right now. Please try again later.',
        })
      }
      return jsonResponse(200, overview)
    })

    expect(await handleGetPopupSummary(new Date(2026, 0, 1))).toEqual({
      stats: {
        wordsReadThisWeek: 1237,
        vocabTotal: 42,
        vocabMastered: 7,
      },
      billing: null,
    })
  })

  it('answers GET_POPUP_SUMMARY from the onMessage listener', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/api/stats/overview')) {
        return jsonResponse(200, overview)
      }
      return jsonResponse(200, billingMe)
    })

    const response = await new Promise(resolve =>
      onMessageListener({ type: 'GET_POPUP_SUMMARY' }, {}, resolve)
    )

    expect(response).toMatchObject({
      stats: { wordsReadThisWeek: 1237, vocabTotal: 42, vocabMastered: 7 },
      billing: {
        subscriptionStatus: 'active',
        lowBalanceThreshold: 20,
        betaBalance: 0,
        betaExpiresAt: null,
      },
    })
  })

  it('passes the beta pool through GET_POPUP_SUMMARY, in Unix seconds', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/api/stats/overview')) {
        return jsonResponse(200, overview)
      }
      return jsonResponse(200, {
        ...billingMe,
        credits: {
          ...billingMe.credits,
          betaBalance: 40,
          betaExpiresAt: 1790000000,
        },
      })
    })

    const response = await new Promise(resolve =>
      onMessageListener({ type: 'GET_POPUP_SUMMARY' }, {}, resolve)
    )

    expect(response).toMatchObject({
      billing: { betaBalance: 40, betaExpiresAt: 1790000000 },
    })
  })

  it('does not gateway-retry either request', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      jsonResponse(503, 'no peers', false)
    )

    await handleGetPopupSummary(new Date(2026, 0, 1))

    expect(global.fetch).toHaveBeenCalledTimes(2)
  })
})

it.each([true, false])('publishes a correlated activation with completed=%s while its document is current', async completed => {
  const approval = { document: 'world', navigation: 0, owner: null }
  const execute = jest.mocked(chrome.scripting.executeScript)
  execute.mockResolvedValue([{ frameId: 0, documentId: 'original', result: { activation: approval } }])
  const send = jest.mocked(chrome.tabs.sendMessage)
  send.mockClear()
  send.mockResolvedValueOnce({ success: true, completed, attemptId: 'run' })
    .mockResolvedValueOnce({ currentness: 'current' })
    .mockResolvedValueOnce({ currentness: 'current' })
  const action = captureLearningModeAction({ tabId: 7 }, sendActivationMessage)
  expect(await action.complete()).toMatchObject({
    kind: 'success', response: { completed }, eligibility: 'document',
  })
  const activationId = send.mock.calls[0][1].activationId
  expect(activationId).toEqual(expect.any(String))
  expect(await action.publication()).toMatchObject({ kind: 'success', eligibility: 'document' })
  expect(send).toHaveBeenLastCalledWith(
    7, { action: 'validateEnxRun', activationId, attemptId: 'run' }, { documentId: 'original' }
  )
  execute.mockResolvedValue([{ frameId: 0, documentId: 'replacement', result: { activation: approval } }])
  expect(await action.publication()).toMatchObject({ kind: 'success', eligibility: 'none' })
})

it('withdraws a popup-local discovery denial on an observed URL-only update', async () => {
  jest.mocked(chrome.scripting.executeScript).mockRejectedValue(new Error('Cannot access a chrome:// URL'))
  const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, sendActivationMessage)
  expect(await action.complete()).toEqual({
    kind: 'failure', failure: 'injection-blocked', eligibility: 'popup-local',
  })
  onActivationTabUpdated(7, { url: 'chrome://version/' }, { id: 7 } as chrome.tabs.Tab)
  expect(await action.publication()).toMatchObject({ eligibility: 'none' })
})

it('cannot publish an old popup action from a new popup document', async () => {
  const url = 'chrome-extension://extension/popup.html'
  jest.mocked(chrome.runtime.getURL).mockReturnValue(url)
  jest.mocked(chrome.scripting.executeScript).mockRejectedValue(new Error('Cannot access a chrome:// URL'))
  let documentId = 'first-popup'
  const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, request =>
    new Promise(resolve => onMessageListener(request, { url, documentId }, resolve))
  )
  expect(await action.complete()).toMatchObject({ eligibility: 'popup-local' })
  documentId = 'reopened-popup'
  expect(await action.publication()).toMatchObject({ eligibility: 'none' })
})

it('lets only the initiating popup document complete its captured activation', async () => {
  const url = 'chrome-extension://extension/popup.html'
  jest.mocked(chrome.runtime.getURL).mockReturnValue(url)
  jest.mocked(chrome.scripting.executeScript).mockResolvedValue([activationTop])
  const send = jest.mocked(chrome.tabs.sendMessage)
  send.mockClear()
  let documentId = 'initiating-popup'
  const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, request =>
    new Promise(resolve => onMessageListener(request, { url, documentId }, resolve))
  )
  await action.discovery
  documentId = 'other-popup'
  await expect(action.complete()).resolves.toMatchObject({ kind: 'cancelled' })
  expect(send).not.toHaveBeenCalled()
})

it.each<{ name: string; contextTypes: chrome.runtime.ExtensionContext['contextType'][] }>([
  { name: 'no matching popup', contextTypes: [] },
  { name: 'multiple matching popups', contextTypes: ['POPUP', 'POPUP'] },
  { name: 'a non-popup context at the same URL', contextTypes: ['TAB'] },
])('withholds selected-document admission with $name', async ({ contextTypes }) => {
  const url = 'chrome-extension://extension/popup.html'
  jest.mocked(chrome.runtime.getURL).mockReturnValue(url)
  jest.mocked(chrome.scripting.executeScript).mockResolvedValue([activationTop])
  const contexts = contextTypes.map((contextType, index) => ({
    contextType,
    contextId: `context-${index}`,
    documentId: `document-${index}`,
    documentUrl: url,
    frameId: 0,
    tabId: contextType === 'TAB' ? 8 : -1,
    windowId: index + 1,
    incognito: false,
  }))
  const send = jest.mocked(chrome.tabs.sendMessage).mockClear()
  send.mockResolvedValueOnce({ success: true, attemptId: 'run' })
    .mockResolvedValueOnce({ currentness: 'current' })

  await jest.mocked(chrome.runtime.getContexts).withImplementation(async () => contexts, async () => {
    const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, request =>
      new Promise(resolve => onMessageListener(request, { url }, resolve))
    )

    await expect(action.complete()).resolves.toMatchObject({ kind: 'success' })
    expect(send.mock.calls[0]).toEqual([
      7,
      { action: 'activateLearningMode', approval: activationTop.result.activation, activationId: expect.any(String) },
      { documentId: activationTop.documentId },
    ])
  })
})

it.each(['ready', 'off', 'superseded'])('returns popup feedback eligibility for the selected attempt (%s)', async status => {
  jest.mocked(chrome.scripting.executeScript).mockResolvedValue([activationTop])
  const badge = jest.mocked(chrome.action.setBadgeText).mockClear()
  const accepted = deferred<void>()
  const started = deferred<unknown>()
  const send = jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => {
    if (message.action === 'validateEnxRun') return { currentness: 'current' }
    if (message.action === 'activateLearningMode') {
      accepted.resolve()
      return started.promise
    }
    return { success: true }
  })
  const act = () => captureLearningModeAction({ tabId: 7, source: 'popup' }, sendActivationMessage)
  const result = act().complete()
  await accepted.promise
  if (status === 'superseded') await act().discovery
  started.resolve({
    success: status !== 'off', reason: status === 'off' ? 'no-article-node' : undefined,
    attemptId: 'selected-attempt',
  })
  await expect(result).resolves.toMatchObject({ eligibility: status === 'superseded' ? 'none' : 'document' })
  expect(send).toHaveBeenCalledWith(7, expect.objectContaining({
    action: 'activateLearningMode', selectedTopDocumentId: 'original',
  }), { documentId: 'original' })
  expect(badge).not.toHaveBeenCalled()
  if (status === 'superseded') {
    expect(send).toHaveBeenCalledWith(7, expect.objectContaining({
      action: 'cancelSelectedStartup',
    }), { documentId: 'original' })
  }
})

describe('exact document operations', () => {
  const files = ['assets/content.tsx-loader-abc123.js']
  const generation = 4
  const sender = { tab: { id: 7 }, frameId: 0, documentId: 'top-doc' }
  it('asks the exact top owner to authorize the browser-supplied child after worker startup', async () => {
    const startup = { topDocumentId: 'top-doc', generation, activationId: 'existing-start' }
    const relay = jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, message) => ({
      allowed: message.documentId === 'child-doc' && message.frameId === 4,
    }))
    for (const documentId of ['child-doc', 'replacement']) {
      const reply = await new Promise(resolve => onMessageListener(
        { type: 'authorizeSelectedChild', startup, documentId: 'child-doc' },
        { ...sender, frameId: 4, documentId }, resolve
      ))
      expect(reply).toEqual({ allowed: documentId === 'child-doc' })
      expect(relay).toHaveBeenLastCalledWith(7, {
        action: 'validateSelectedChild', startup, frameId: 4, documentId,
      }, { documentId: 'top-doc' })
    }
  })
  const operations = [
    { type: 'probeDocumentDiscovery', operation: 'probe' },
    {
      type: 'injectExactDocument',
      operation: 'inject',
      documentId: 'child-doc',
    },
    {
      type: 'relayExactDocument',
      operation: 'relay',
      documentId: 'child-doc',
      message: { action: 'ping' },
    },
  ] as const

  const send = (request: object, from: object = sender) =>
    new Promise(resolve => {
      onMessageListener(request, from, resolve)
    })

  const suppliedTarget = (operation: (typeof operations)[number]) =>
    'documentId' in operation ? { targetDocumentId: operation.documentId } : {}

  beforeEach(() => {
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: files }],
    })
    ;(chrome.scripting.executeScript as jest.Mock).mockReset()
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue([])
    ;(chrome.tabs.sendMessage as jest.Mock).mockReset()
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({ ok: true })
    ;(chrome.storage.local.set as jest.Mock).mockClear()
    ;(chrome.storage.session.set as jest.Mock).mockClear()
    ;(chrome.permissions.request as jest.Mock).mockClear()
  })

  it.each([
    ['missing tab', { frameId: 0, documentId: 'top-doc' }],
    ['negative tab', { tab: { id: -1 }, frameId: 0, documentId: 'top-doc' }],
    ['fractional tab', { tab: { id: 1.5 }, frameId: 0, documentId: 'top-doc' }],
    [
      'non-finite tab',
      { tab: { id: Number.NaN }, frameId: 0, documentId: 'top-doc' },
    ],
    [
      'infinite tab',
      {
        tab: { id: Number.POSITIVE_INFINITY },
        frameId: 0,
        documentId: 'top-doc',
      },
    ],
    ['subframe', { tab: { id: 7 }, frameId: 3, documentId: 'top-doc' }],
    ['missing document', { tab: { id: 7 }, frameId: 0 }],
    ['empty document', { tab: { id: 7 }, frameId: 0, documentId: '' }],
  ] as const)(
    'rejects an invalid sender (%s) without a browser call',
    async (_name, from) => {
      for (const operation of operations) {
        const response = await send(
          {
            ...operation,
            generation,
            originatingDocumentId: 'attacker-doc',
            tabId: 99,
          },
          from
        )
        expect(response).toEqual({
          ok: false,
          operation: operation.operation,
          reason: 'invalid-sender',
          generation,
          ...suppliedTarget(operation),
        })
        expect(response).not.toHaveProperty('originatingDocumentId')
        expect(JSON.stringify(response)).not.toContain('attacker-doc')
      }
      expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    }
  )

  it('omits correlation fields an invalid sender did not supply', async () => {
    const response = await send(
      {
        type: 'injectExactDocument',
        generation: Number.NaN,
        documentId: '',
        originatingDocumentId: 'attacker-doc',
      },
      { tab: { id: -1 }, frameId: 0, documentId: 'top-doc' }
    )

    expect(response).toEqual({
      ok: false,
      operation: 'inject',
      reason: 'invalid-sender',
    })
    expect(response).not.toHaveProperty('generation')
    expect(response).not.toHaveProperty('targetDocumentId')
    expect(response).not.toHaveProperty('originatingDocumentId')
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it.each(operations)(
    'rejects a conflicting origin for $operation',
    async operation => {
      const response = await send({
        ...operation,
        generation,
        originatingDocumentId: 'attacker-doc',
        tabId: 99,
      })

      expect(response).toEqual({
        ok: false,
        operation: operation.operation,
        reason: 'conflicting-origin',
        originatingDocumentId: 'top-doc',
        generation,
        ...suppliedTarget(operation),
      })
      expect(JSON.stringify(response)).not.toContain('attacker-doc')
      expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
    }
  )

  it('returns every probed frame of the sender tab', async () => {
    ;(chrome.scripting.executeScript as jest.Mock).mockResolvedValue([
      {
        documentId: 'top-doc',
        frameId: 0,
        result: { token: null, url: 'https://mail.163.com/js6/main.jsp' },
      },
      {
        documentId: '',
        frameId: 2,
        result: { token: 'skip', url: 'https://mail.163.com/empty' },
      },
      {
        documentId: 'child-doc',
        frameId: 7,
        result: {
          token: 'marker',
          url: 'https://mail.163.com/js6/read/readhtml3.jsp',
        },
      },
    ])

    await expect(
      send({ type: 'probeDocumentDiscovery', generation, tabId: 99 })
    ).resolves.toEqual({
      ok: true,
      operation: 'probe',
      originatingDocumentId: 'top-doc',
      generation,
      frames: [
        {
          documentId: 'top-doc',
          frameId: 0,
          token: null,
          url: 'https://mail.163.com/js6/main.jsp',
        },
        {
          documentId: 'child-doc',
          frameId: 7,
          token: 'marker',
          url: 'https://mail.163.com/js6/read/readhtml3.jsp',
        },
      ],
    })
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1)
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, allFrames: true },
      func: readDocumentDiscoveryMarker,
      args: [DOCUMENT_DISCOVERY_MARKER],
    })
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  })

  it('reports a rejected probe without a target document', async () => {
    ;(chrome.scripting.executeScript as jest.Mock).mockRejectedValue(
      new Error('Cannot access')
    )

    const response = await send({ type: 'probeDocumentDiscovery', generation })

    expect(response).toEqual({
      ok: false,
      operation: 'probe',
      reason: 'probe-rejected',
      originatingDocumentId: 'top-doc',
      generation,
    })
    expect(response).not.toHaveProperty('targetDocumentId')
  })

  it('injects the manifest bundle into the exact document', async () => {
    await expect(
      send({
        type: 'injectExactDocument',
        generation,
        documentId: 'child-doc',
        tabId: 99,
        url: 'https://mail.163.com/js6/read/readhtml3.jsp',
      })
    ).resolves.toEqual({
      ok: true,
      operation: 'inject',
      originatingDocumentId: 'top-doc',
      targetDocumentId: 'child-doc',
      generation,
    })
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1)
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, documentIds: ['child-doc'] },
      files,
    })
  })

  it('reports injection failure when the manifest lists no content script', async () => {
    ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
      content_scripts: [{ js: [] }],
    })

    await expect(
      send({
        type: 'injectExactDocument',
        generation,
        documentId: 'child-doc',
      })
    ).resolves.toEqual({
      ok: false,
      operation: 'inject',
      reason: 'injection-failed',
      originatingDocumentId: 'top-doc',
      targetDocumentId: 'child-doc',
      generation,
    })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('reports an injection failure for that same document', async () => {
    ;(chrome.scripting.executeScript as jest.Mock).mockRejectedValue(
      new Error('No document with id')
    )

    const response = await send({
      type: 'injectExactDocument',
      generation,
      documentId: 'child-doc',
    })

    expect(response).toEqual({
      ok: false,
      operation: 'inject',
      reason: 'injection-failed',
      originatingDocumentId: 'top-doc',
      targetDocumentId: 'child-doc',
      generation,
    })
    const [call] = (chrome.scripting.executeScript as jest.Mock).mock.calls
    expect(call[0].target).toEqual({ tabId: 7, documentIds: ['child-doc'] })
    expect(call[0].target.allFrames).toBeUndefined()
    expect(call[0].target.frameIds).toBeUndefined()
  })

  it('relays one message to the exact document', async () => {
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue({ success: true })

    await expect(
      send({
        type: 'relayExactDocument',
        generation,
        documentId: 'child-doc',
        message: { action: 'ping' },
        tabId: 99,
      })
    ).resolves.toEqual({
      ok: true,
      operation: 'relay',
      originatingDocumentId: 'top-doc',
      targetDocumentId: 'child-doc',
      generation,
      reply: { success: true },
    })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: 'ping' },
      { documentId: 'child-doc' }
    )
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it.each([
    [
      'rejects with no receiver',
      () => {
        ;(chrome.tabs.sendMessage as jest.Mock).mockRejectedValue(
          new Error('Receiving end does not exist')
        )
      }, 'no-receiver',
    ],
    [
      'throws',
      () => {
        ;(chrome.tabs.sendMessage as jest.Mock).mockImplementation(() => {
          throw new Error('Extension context invalidated')
        })
      }, 'relay-failed',
    ],
  ] as const)(
    'reports a relay failure when sendMessage %s',
    async (_mode, fail, reason) => {
      fail()

      await expect(
        send({
          type: 'relayExactDocument',
          generation,
          documentId: 'child-doc',
          message: { action: 'ping' },
        })
      ).resolves.toEqual({
        ok: false,
        operation: 'relay',
        reason,
        originatingDocumentId: 'top-doc',
        targetDocumentId: 'child-doc',
        generation,
      })
      expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1)
    }
  )

  it('injects again without storing authorization', async () => {
    await send({
      type: 'injectExactDocument',
      generation,
      documentId: 'child-doc',
    })
    await send({
      type: 'injectExactDocument',
      generation: 5,
      documentId: 'child-doc',
    })

    expect(chrome.storage.local.set).not.toHaveBeenCalled()
    expect(chrome.storage.session.set).not.toHaveBeenCalled()
    expect(chrome.permissions.request).not.toHaveBeenCalled()
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(2)
  })

  it('rejects a non-finite generation without echoing it', async () => {
    const response = await send({
      type: 'probeDocumentDiscovery',
      generation: Number.NaN,
    })

    expect(response).toEqual({
      ok: false,
      operation: 'probe',
      reason: 'invalid-request',
      originatingDocumentId: 'top-doc',
    })
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('rejects inject without a child document id', async () => {
    const response = await send({
      type: 'injectExactDocument',
      generation,
      documentId: '',
    })

    expect(response).toEqual({
      ok: false,
      operation: 'inject',
      reason: 'invalid-request',
      originatingDocumentId: 'top-doc',
      generation,
    })
    expect(response).not.toHaveProperty('targetDocumentId')
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled()
  })

  it('rejects a relay payload that is not a record', async () => {
    await expect(
      send({
        type: 'relayExactDocument',
        generation,
        documentId: 'child-doc',
        message: ['not', 'a', 'record'],
      })
    ).resolves.toEqual({
      ok: false,
      operation: 'relay',
      reason: 'invalid-request',
      originatingDocumentId: 'top-doc',
      targetDocumentId: 'child-doc',
      generation,
    })
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled()
  })
})

const policyStartup = (
  chrome.runtime.onStartup.addListener as jest.Mock
).mock.calls.at(-1)?.[0]

it('refreshes the HomeLab theme policy through background messages', async () => {
  const { config } = jest.requireMock('@/config/env')
  config.environment = 'homelab'
  jest.useFakeTimers()
  jest.setSystemTime(100000)
  const fetchPolicy = jest
    .fn()
    .mockResolvedValue(jsonResponse(200, { themeSwitchEnabled: true }))
  global.fetch = fetchPolicy
  const request = () =>
    new Promise(resolve =>
      onMessageListener({ type: 'refreshThemePolicy' }, {}, resolve)
    )
  try {
    await Promise.all([request(), request()])
    expect(fetchPolicy).toHaveBeenCalledTimes(1)
    expect(fetchPolicy).toHaveBeenCalledWith(
      'http://localhost:3000/theme-policy',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' })
    )
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-theme-policy-expires-at': 160000,
    })
    fetchPolicy.mockResolvedValueOnce(jsonResponse(200, { themeSwitchEnabled: false }))
    jest.setSystemTime(159999)
    expect(await request()).toBe(160000)
    expect(fetchPolicy).toHaveBeenCalledTimes(1)
    jest.setSystemTime(160000)
    expect(await request()).toBe(0)
    jest.setSystemTime(220000)
    config.environment = 'production'
    const delayed = deferred<Response>()
    fetchPolicy.mockReturnValueOnce(delayed.promise)
    policyStartup()
    const timedOut = request()
    await jest.advanceTimersByTimeAsync(5000)
    expect(await timedOut).toBe(0)
    expect(fetchPolicy.mock.calls[2][1].signal.aborted).toBe(true)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-theme-policy-expires-at': 0,
    })
    delayed.resolve(jsonResponse(200, { themeSwitchEnabled: true }))
    await request()
    expect(fetchPolicy).toHaveBeenCalledTimes(3)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-theme-policy-expires-at': 0,
    })
    jest.setSystemTime(280000)
    fetchPolicy.mockResolvedValueOnce(
      jsonResponse(200, { themeSwitchEnabled: 'true' })
    )
    expect(await request()).toBe(0)
    jest.setSystemTime(340000)
    expect(await request()).toBe(400000)
    jest.setSystemTime(400000)
    fetchPolicy.mockRejectedValueOnce(new Error('offline'))
    expect(await request()).toBe(0)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-theme-policy-expires-at': 0,
    })
    jest.setSystemTime(460000)
    fetchPolicy.mockImplementationOnce((_url, { signal }) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () =>
          setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), 1)
        )
      })
    )
    const locked = request()
    await jest.advanceTimersByTimeAsync(5000)
    expect(await locked).toBe(0)
    expect(fetchPolicy.mock.calls[6][1].signal.aborted).toBe(true)
    await jest.advanceTimersByTimeAsync(1)
    expect(await request()).toBe(0)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-theme-policy-expires-at': 0,
    })
    jest.setSystemTime(520000)
    for (const target of ['development', 'homelab-test', 'production-cn', 'homelab-cn', 'test']) {
      config.environment = target
      expect(await request()).toBe(0)
    }
    expect(fetchPolicy).toHaveBeenCalledTimes(7)
  } finally {
    config.environment = 'test'
    jest.useRealTimers()
  }
})

const restartAuth = selectWorkerAuth.getMockImplementation()!

it('invalidates a previously enabled policy on independent worker initialization', async () => {
  const { config } = jest.requireMock('@/config/env')
  config.environment = 'production'
  const reply = deferred<Response>()
  global.fetch = jest.fn().mockReturnValue(reply.promise)
  const save = chrome.storage.local.set as jest.Mock
  save.mockClear()
  selectWorkerAuth.mockImplementation(restartAuth)
  setClerkSession(null)
  ;(chrome.sidePanel.setOptions as jest.Mock).mockResolvedValue(undefined)
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
    'enx-theme-policy-expires-at': Date.now() + 60000,
    'enx-popup-policy-expires-at': Date.now() + 60000,
  })
  try {
    jest.isolateModules(() => {
      jest.requireActual('../background')
    })
    expect(save).toHaveBeenCalledWith({ 'enx-theme-policy-expires-at': 0 })
    expect(save).toHaveBeenCalledWith({ 'enx-popup-policy-expires-at': 0 })
    const messages = (chrome.runtime.onMessage.addListener as jest.Mock).mock
      .calls
    const listener = messages.at(-1)?.[0]
    const result = new Promise(resolve =>
      listener({ type: 'refreshThemePolicy' }, {}, resolve)
    )
    const popupResult = new Promise(resolve =>
      listener({ type: 'refreshPopupPolicy' }, {}, resolve)
    )
    reply.resolve(jsonResponse(404, {}))
    expect(await result).toBe(0)
    expect(await popupResult).toBe(0)
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:3000/theme-policy',
      expect.anything()
    )
  } finally {
    config.environment = 'test'
  }
})

it('refreshes popup policy independently on every target', async () => {
  const { config } = jest.requireMock('@/config/env')
  const originalBase = config.frontendBaseUrl
  config.frontendBaseUrl = 'http://localhost:3000/app/'
  jest.useFakeTimers()
  jest.setSystemTime(600000)
  const fetchPolicy = jest
    .fn()
    .mockResolvedValue(jsonResponse(200, { popupStatsEnabled: true }))
  global.fetch = fetchPolicy
  const request = () =>
    new Promise(resolve =>
      onMessageListener({ type: 'refreshPopupPolicy' }, {}, resolve)
    )
  try {
    for (const target of [
      'development',
      'homelab-test',
      'production-cn',
      'homelab-cn',
      'test',
      'logto-fixture',
      'production',
      'homelab',
    ]) {
      config.environment = target
      const expiry = Date.now() + 60000
      expect(await Promise.all([request(), request()])).toEqual([
        expiry,
        expiry,
      ])
      expect(await request()).toBe(expiry)
      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        'enx-popup-policy-expires-at': expiry,
      })
      jest.setSystemTime(expiry)
    }
    expect(fetchPolicy).toHaveBeenCalledTimes(8)
    expect(fetchPolicy).toHaveBeenCalledWith(
      'http://localhost:3000/popup-policy',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' })
    )
    const malformed = {
      ...jsonResponse(200, {}),
      json: () => {
        throw new SyntaxError('Invalid JSON')
      },
    }
    for (const response of [
      malformed,
      jsonResponse(200, { popupStatsEnabled: false }),
      jsonResponse(200, {}),
      jsonResponse(200, { popupStatsEnabled: 'true' }),
      jsonResponse(404, { popupStatsEnabled: true }),
      jsonResponse(201, { popupStatsEnabled: true }),
    ]) {
      fetchPolicy.mockResolvedValueOnce(response)
      expect(await request()).toBe(0)
      expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
        'enx-popup-policy-expires-at': 0,
      })
      jest.setSystemTime(Date.now() + 60000)
    }
    fetchPolicy.mockRejectedValueOnce(new Error('offline'))
    expect(await request()).toBe(0)
    jest.setSystemTime(Date.now() + 60000)
    const delayed = deferred<Response>()
    fetchPolicy.mockReturnValueOnce(delayed.promise)
    const pending = request()
    const concurrent = request()
    await jest.advanceTimersByTimeAsync(5000)
    expect(await Promise.all([pending, concurrent])).toEqual([0, 0])
    expect(fetchPolicy.mock.calls.at(-1)![1].signal.aborted).toBe(true)
    delayed.resolve(jsonResponse(200, { popupStatsEnabled: true }))
    expect(await request()).toBe(0)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-popup-policy-expires-at': 0,
    })
    const theme = await new Promise(resolve =>
      onMessageListener({ type: 'refreshThemePolicy' }, {}, resolve)
    )
    expect(theme).toBe(0)
    jest.setSystemTime(Date.now() + 60000)
    expect(await request()).toBe(Date.now() + 60000)
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      'enx-popup-policy-expires-at': Date.now() + 60000,
    })
  } finally {
    config.frontendBaseUrl = originalBase
    config.environment = 'test'
    jest.useRealTimers()
  }
})

describe('pronunciation recording bridge', () => {
  const send = (request: unknown, sender: unknown = { tab: { id: 12 } }) =>
    new Promise<unknown>(resolve => onMessageListener(request, sender, resolve))

  const apiRecording = {
    status: 'available',
    recording: {
      id: 101,
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-dogs.ogg',
      source: 'wikimedia-commons',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:En-us-dogs.ogg',
      author: 'Reader',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      credit: {
        display: { text: 'Reader' },
        creator: { text: 'Reader' },
        source: { text: 'Own work' },
      },
    },
  }

  let fetchSpy: jest.Mock

  beforeEach(() => {
    jest.resetAllMocks()
    __resetClerkClientCacheForTests()
    fetchSpy = jest.fn()
    global.fetch = fetchSpy as unknown as typeof fetch
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.tabs.sendMessage as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.runtime.sendMessage as jest.Mock).mockResolvedValue(undefined)
  })

  it('posts word-only JSON to the signed-in route and maps numeric id to string', async () => {
    setClerkSession('jwt-signed-in')
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => apiRecording,
    })

    const reply = await send({
      type: 'getPronunciationRecording',
      word: 'dog’s',
      requestId: 'bg-signed-in',
    })

    expect(reply).toMatchObject({
      status: 'available',
      recording: { id: '101', url: apiRecording.recording.url },
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'http://localhost:8090/api/pronunciation/recording'
    )
    expect(fetchSpy.mock.calls[0][1].body).toBe(JSON.stringify({ word: 'dog’s' }))
    expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBe(
      'Bearer jwt-signed-in'
    )
  })

  it('posts word-only JSON to the anonymous route when never signed in', async () => {
    setClerkSession(null)
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => apiRecording,
    })

    const reply = await send({
      type: 'getPronunciationRecording',
      word: 'dog’s',
      requestId: 'bg-anon',
    })

    expect(reply).toMatchObject({ status: 'available' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'http://localhost:8090/api/anonymous/pronunciation/recording'
    )
    expect(fetchSpy.mock.calls[0][1].body).toBe(JSON.stringify({ word: 'dog’s' }))
    expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBeUndefined()
  })

  it('keeps previously signed-in signed-out users off the anonymous route (ADR-160 Decision 2)', async () => {
    setClerkSession(null)
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({
      'enx-ever-signed-in': true,
    })

    const reply = await send({
      type: 'getPronunciationRecording',
      word: 'dog’s',
      requestId: 'bg-signed-out',
    })

    expect(reply).toEqual({ status: 'unavailable' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('aborts worker fetch on cancelPronunciation and prevents retries on 401/503/404', async () => {
    setClerkSession('jwt-signed-in')
    const inflight = deferred<unknown>()
    const fetchStarted = deferred<void>()
    let capturedSignal: AbortSignal | undefined
    fetchSpy.mockImplementationOnce((_url, init) => {
      capturedSignal = init?.signal
      fetchStarted.resolve()
      return inflight.promise
    })

    const pending = send({
      type: 'getPronunciationRecording',
      word: 'read',
      requestId: 'bg-cancel',
    })
    await fetchStarted.promise
    expect(capturedSignal?.aborted).toBe(false)

    await send({ type: 'cancelPronunciation', requestId: 'bg-cancel' })
    expect(capturedSignal?.aborted).toBe(true)

    inflight.resolve({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => 'expired',
    })
    await expect(pending).resolves.toEqual({ status: 'aborted' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Older API 404: single attempt, no retry, unavailable reply.
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({ message: 'not found' }),
    })
    await expect(
      send({
        type: 'getPronunciationRecording',
        word: 'read',
        requestId: 'bg-404',
      })
    ).resolves.toEqual({ status: 'unavailable' })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})

describe('background onMessage / dispatcher boundary', () => {
  const originalPinnedFlag = process.env.VITE_PINNED_SENTENCES_ENABLED

  beforeEach(() => {
    jest.resetAllMocks()
    ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({})
    ;(chrome.storage.session.set as jest.Mock).mockResolvedValue(undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    if (originalPinnedFlag === undefined) {
      delete process.env.VITE_PINNED_SENTENCES_ENABLED
    } else {
      process.env.VITE_PINNED_SENTENCES_ENABLED = originalPinnedFlag
    }
  })

  it('throws synchronously before opening the channel when request is null or undefined', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const sendResponse = jest.fn()

    expect(() =>
      onMessageListener(null, { tab: { id: 7 } }, sendResponse)
    ).toThrow(TypeError)
    expect(() =>
      onMessageListener(undefined, { tab: { id: 7 } }, sendResponse)
    ).toThrow(TypeError)
    expect(sendResponse).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenNthCalledWith(
      1,
      'Background received message:',
      undefined
    )
    expect(logSpy).toHaveBeenNthCalledWith(
      2,
      'Background received message:',
      undefined
    )
  })

  it('accepts a legacy action key, prefers type over action, and replies to unknown actions', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

    const dispatch = (message: unknown) => {
      let keepOpen = false
      const reply = new Promise(resolve => {
        keepOpen = onMessageListener(message, { tab: { id: 7 } }, resolve)
      })
      return { keepOpen, reply }
    }

    const legacy = dispatch({ action: 'getExplanationLanguage' })
    expect(legacy.keepOpen).toBe(true)
    await expect(legacy.reply).resolves.toEqual({
      success: true,
      explanationLanguage: 'zh-Hans',
    })
    expect(logSpy).toHaveBeenCalledWith(
      'Background received message:',
      'getExplanationLanguage'
    )

    const typeWins = dispatch({
      type: 'getExplanationLanguage',
      action: 'hello',
    })
    expect(typeWins.keepOpen).toBe(true)
    await expect(typeWins.reply).resolves.toEqual({
      success: true,
      explanationLanguage: 'zh-Hans',
    })

    const unknown = dispatch({ type: 'notARealAction' })
    expect(unknown.keepOpen).toBe(true)
    await expect(unknown.reply).resolves.toEqual({
      success: false,
      error: 'Unknown action: notARealAction',
    })
    expect(logSpy).toHaveBeenCalledWith(
      'Background received message:',
      'notARealAction'
    )
  })

  it('runs sidePanel.open() synchronously before the listener returns for openSentencePanel', async () => {
    ;(chrome.sidePanel.setOptions as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.sidePanel.open as jest.Mock).mockResolvedValue(undefined)
    ;(chrome.runtime.getContexts as jest.Mock).mockResolvedValue([])

    let keepOpen = false
    const replyPromise = new Promise(resolve => {
      keepOpen = onMessageListener(
        {
          type: 'openSentencePanel',
          word: 'great',
          sentence: 'Cats are great pets.',
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(keepOpen).toBe(true)
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ tabId: 7 })
    await expect(replyPromise).resolves.toEqual({
      success: true,
      panelOpened: true,
    })
  })

  it('preserves null and write-failed catch replies for thrown listSentencePinIds and pinSentence', async () => {
    process.env.VITE_PINNED_SENTENCES_ENABLED = 'true'
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(chrome.runtime.getURL as jest.Mock).mockImplementation(() => {
      throw new Error('panel url lookup failed')
    })

    let listKeepOpen = false
    const listReply = await new Promise(resolve => {
      listKeepOpen = onMessageListener(
        { type: 'listSentencePinIds', binding: 'b1' },
        { url: 'chrome-extension://ext/sidepanel.html?tabId=7' },
        resolve
      )
    })
    expect(listKeepOpen).toBe(true)
    expect(listReply).toBeNull()
    expect(chrome.runtime.getURL).toHaveBeenCalledTimes(1)
    expect(logSpy).toHaveBeenCalledWith(
      'Background received message:',
      'listSentencePinIds'
    )
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('pinned-sentences: list request failed')
    )

    let pinKeepOpen = false
    const pinReply = await new Promise(resolve => {
      pinKeepOpen = onMessageListener(
        { type: 'pinSentence', binding: 'b1' },
        { url: 'chrome-extension://ext/sidepanel.html?tabId=7' },
        resolve
      )
    })
    expect(pinKeepOpen).toBe(true)
    expect(pinReply).toEqual({ ok: false, code: 'write-failed' })
    expect(chrome.runtime.getURL).toHaveBeenCalledTimes(2)
    expect(logSpy).toHaveBeenCalledWith(
      'Background received message:',
      'pinSentence'
    )
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('pinned-sentences: request failed')
    )
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

describe('background onMessage / reportReadingProgress (ADR-028)', () => {
  const send = (message: unknown) =>
    new Promise(resolve => onMessageListener(message, {}, resolve))

  const installStatsQueue = () => {
    const bag: Record<string, unknown> = {}
    ;(chrome.storage.local.get as jest.Mock).mockImplementation(async (k: string) => ({
      [k]: bag[k],
    }))
    ;(chrome.storage.local.set as jest.Mock).mockImplementation(
      async (items: Record<string, unknown>) => {
        Object.assign(bag, items)
      }
    )
    return bag
  }

  beforeEach(() => {
    jest.resetAllMocks()
    ;(global.fetch as jest.Mock) = jest.fn()
  })

  it('queues a signed-in delta and submits it to /api/stats/ingest', async () => {
    setClerkSession('clerk-session-jwt')
    const bag = installStatsQueue()
    ;(global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse(500, { success: false, message: 'retry later' })
    )

    const delta = { wordsRead: 120, articlesRead: 1 }
    const reply = await send({ type: 'reportReadingProgress', delta })

    expect(reply).toEqual({ success: true, queued: true })
    const queued = bag[STATS_QUEUE_STORAGE_KEY] as QueuedReport[]
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ delta, attempts: 1 })
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/stats/ingest'),
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('replies queued: false and queues nothing when signed out', async () => {
    setClerkSession(null)
    const bag = installStatsQueue()

    const reply = await send({
      type: 'reportReadingProgress',
      delta: { wordsRead: 120, articlesRead: 1 },
    })

    expect(reply).toEqual({ success: true, queued: false })
    expect(bag[STATS_QUEUE_STORAGE_KEY]).toBeUndefined()
    expect(chrome.storage.local.set).not.toHaveBeenCalledWith(
      expect.objectContaining({ [STATS_QUEUE_STORAGE_KEY]: expect.anything() })
    )
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
