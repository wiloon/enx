// The service worker's error reporting (ADR-117). Enabled before each
// `import('../background')`, because the build flag is read when the module loads.
import {
  enableReporting,
  mechanismOf,
  sentEvents,
} from '@/test/sentryProbe'

// jscpd:ignore-start (jest.mock factories are hoisted, so each suite spells out its own env)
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
    environment: 'test',
  },
}))
// jscpd:ignore-end (end of the env mock factory)
jest.mock('@/lib/auth/selectWorkerAuth', () =>
  jest.requireActual('@/test/fakeWorkerAuth')
)

type Listener = (
  request: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => boolean

let reporting: ReturnType<typeof enableReporting>
let added: [string, EventListener][] = []

async function loadWorker(subject: string | null, dsn?: string) {
  jest.resetModules()
  reporting = enableReporting()
  if (dsn !== undefined) process.env.VITE_SENTRY_DSN = dsn
  const realAdd = self.addEventListener.bind(self)
  jest.spyOn(self, 'addEventListener').mockImplementation(((
    type: string,
    listener: EventListener
  ) => {
    added.push([type, listener])
    realAdd(type, listener)
  }) as typeof self.addEventListener)
  const auth = await import('@/test/fakeWorkerAuth')
  auth.createClient.mockImplementation(async () => auth.fakeSession(subject))
  const addListener = chrome.runtime.onMessage.addListener as jest.Mock
  addListener.mockClear()
  await import('../background')
  return addListener.mock.calls[0][0] as Listener
}

async function failingMessage(listener: Listener) {
  ;(chrome.storage.local.get as jest.Mock).mockRejectedValue(
    new Error('enx-secret-phrase')
  )
  jest.spyOn(console, 'error').mockImplementation(() => {})
  return new Promise(resolve => {
    listener({ type: 'pinHintDismissed' }, {}, resolve)
  })
}

afterEach(() => {
  reporting?.restore()
  jest.restoreAllMocks()
  for (const [type, listener] of added) self.removeEventListener(type, listener)
  added = []
})

describe('service worker envelope forwarder (content script errors)', () => {
  const ENVELOPE = [
    { sent_at: '2026-01-01T00:00:00.000Z' },
    [[{ type: 'event' }, { message: 'from the content script' }]],
  ]

  const forward = (listener: Listener, message: Record<string, unknown>) =>
    new Promise(resolve => {
      listener({ type: 'SENTRY_ENVELOPE', ...message }, {}, resolve)
    })

  const posts = () =>
    reporting.fetchMock.mock.calls as unknown as [
      string,
      { body: string },
    ][]

  it('posts the envelope to the endpoint derived from the DSN, ignoring a url in the message', async () => {
    const listener = await loadWorker('user-a')

    await forward(listener, {
      envelope: ENVELOPE,
      url: 'https://evil.example/api/9/envelope/',
      dsn: 'https://k@evil.example/9',
    })

    await sentEvents(reporting.fetchMock, 1)
    expect(posts()).toHaveLength(1)
    const [url, init] = posts()[0]
    expect(url).toMatch(/^http:\/\/localhost:8766\/api\/1\/envelope\/\?/)
    expect(url).toContain('sentry_key=test')
    expect(init.body).toContain('from the content script')
  })

  it('drops an envelope over 200 KB', async () => {
    const listener = await loadWorker('user-a')
    const big = [
      ENVELOPE[0],
      [[{ type: 'event' }, { message: 'x'.repeat(200 * 1024) }]],
    ]

    await forward(listener, { envelope: big })

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reporting.fetchMock).not.toHaveBeenCalled()
  })

  it('ignores a message that carries no envelope', async () => {
    const listener = await loadWorker('user-a')

    await forward(listener, { envelope: 'not an envelope' })
    await forward(listener, {})

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reporting.fetchMock).not.toHaveBeenCalled()
  })

  it('does nothing when the build carries no DSN', async () => {
    const listener = await loadWorker('user-a', '')

    await forward(listener, { envelope: ENVELOPE })

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reporting.fetchMock).not.toHaveBeenCalled()
  })
})

describe('service worker error reporting', () => {
  it('keeps the Internal error reply and reports one worker event', async () => {
    const listener = await loadWorker('user-a')

    const reply = await failingMessage(listener)

    expect(reply).toEqual({ success: false, error: 'Internal error' })
    const events = await sentEvents(reporting.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(events[0].tags?.context).toBe('worker')
    expect(events[0].release).toBe('chrome-v1.2.3')
    expect(events[0].user).toEqual({ id: 'user-a' })
  })

  it('reports recordPageWordLookup session write failures with the Internal error reply and log', async () => {
    const listener = await loadWorker('user-a')
    const writeError = new Error('enx-secret-phrase')
    ;(chrome.storage.session.set as jest.Mock).mockRejectedValueOnce(writeError)
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    let keepOpen = false
    const reply = await new Promise(resolve => {
      keepOpen = listener(
        {
          type: 'recordPageWordLookup',
          word: 'great',
          ecp: {
            Key: 'great',
            English: 'great',
            Pronunciation: '',
            Chinese: '好',
            WordType: 0,
          },
        },
        { tab: { id: 7 } },
        resolve
      )
    })

    expect(keepOpen).toBe(true)
    expect(reply).toEqual({ success: false, error: 'Internal error' })
    expect(logSpy).toHaveBeenCalledWith(
      'Background received message:',
      'recordPageWordLookup'
    )
    expect(errorSpy).toHaveBeenCalledWith('Error handling message:', writeError)
    const events = await sentEvents(reporting.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(mechanismOf(events[0])).toBe('auto.worker.onmessage')
    expect(JSON.stringify(events)).not.toContain('enx-secret-phrase')
  })

  it('sends no user when signed out', async () => {
    const listener = await loadWorker(null)

    await failingMessage(listener)

    const events = await sentEvents(reporting.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(events[0].user).toBeUndefined()
  })

  it('reports an unhandled rejection on self', async () => {
    await loadWorker('user-a')

    const event = new Event('unhandledrejection') as Event & {
      reason: unknown
    }
    event.reason = new Error('enx-secret-phrase')
    self.dispatchEvent(event)

    const events = await sentEvents(reporting.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(mechanismOf(events[0])).toBe('auto.browser.unhandledrejection')
    expect(JSON.stringify(events)).not.toContain('enx-secret-phrase')
  })
})
