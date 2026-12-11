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

async function loadWorker(subject: string | null) {
  jest.resetModules()
  reporting = enableReporting()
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
