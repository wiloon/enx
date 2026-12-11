import { Component, type ReactNode } from 'react'
import { act } from 'react'
import {
  enableReporting,
  mechanismOf,
  sentEvents,
} from '@/test/sentryProbe'

const OWNER_KEY = 'enx-account-session-owner'

type Reporting = typeof import('../errorReporting')
type StorageListener = (
  changes: Record<string, { newValue?: unknown }>,
  area: string
) => void

let reporting: ReturnType<typeof enableReporting> | undefined
let added: [string, EventListener][] = []
let storageListeners: StorageListener[] = []
let container: HTMLElement

async function load(owner: unknown = null): Promise<Reporting> {
  jest.resetModules()
  jest.useRealTimers()
  const realAdd = window.addEventListener.bind(window)
  jest.spyOn(window, 'addEventListener').mockImplementation(((
    type: string,
    listener: EventListener
  ) => {
    added.push([type, listener])
    realAdd(type, listener)
  }) as typeof window.addEventListener)
  ;(chrome.storage.session.get as jest.Mock).mockResolvedValue({
    [OWNER_KEY]: owner,
  })
  ;(chrome.storage.onChanged.addListener as jest.Mock).mockImplementation(
    (listener: StorageListener) => storageListeners.push(listener)
  )
  jest.spyOn(console, 'error').mockImplementation(() => {})
  return import('../errorReporting')
}

function Throws(): ReactNode {
  throw new Error('enx-secret-phrase')
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? 'fallback' : this.props.children
  }
}

beforeEach(() => {
  container = document.createElement('div')
})

afterEach(() => {
  reporting?.restore()
  reporting = undefined
  jest.restoreAllMocks()
  for (const [type, listener] of added) {
    window.removeEventListener(type, listener)
  }
  added = []
  storageListeners = []
})

describe('page error reporting, enabled', () => {
  beforeEach(() => {
    reporting = enableReporting()
  })

  it('reports an error no boundary catches through onUncaughtError', async () => {
    const { createReportingRoot } = await load('user-a')
    const root = createReportingRoot(container, 'popup')

    await act(async () => root.render(<Throws />))

    const events = await sentEvents(reporting!.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(mechanismOf(events[0])).toBe('auto.react.on_uncaught_error')
    expect(events[0].tags?.context).toBe('popup')
    expect(events[0].release).toBe('chrome-v1.2.3')
    // ADR-117: no IP, so the SDK must not ask Relay to infer it.
    expect(events[0].sdk?.settings?.infer_ip).toBe('never')
    expect(JSON.stringify(events)).not.toContain('enx-secret-phrase')
  })

  it('reports an error a boundary caught through onCaughtError', async () => {
    const { createReportingRoot } = await load('user-a')
    const root = createReportingRoot(container, 'sidepanel')

    await act(async () =>
      root.render(
        <Boundary>
          <Throws />
        </Boundary>
      )
    )

    const events = await sentEvents(reporting!.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(mechanismOf(events[0])).toBe('auto.react.on_caught_error')
    expect(events[0].tags?.context).toBe('sidepanel')
    expect(container.textContent).toBe('fallback')
  })

  it('reports an unhandled rejection on window', async () => {
    const { createReportingRoot } = await load('user-a')
    createReportingRoot(container, 'options')

    const event = new Event('unhandledrejection') as Event & { reason: unknown }
    event.reason = new Error('enx-secret-phrase')
    window.dispatchEvent(event)

    const events = await sentEvents(reporting!.fetchMock, 1)
    expect(events).toHaveLength(1)
    expect(mechanismOf(events[0])).toBe('auto.browser.unhandledrejection')
    expect(events[0].tags?.context).toBe('options')
  })

  it('tags the event with the account-session owner, and drops it on sign-out', async () => {
    const { createReportingRoot } = await load('user-a')
    createReportingRoot(container, 'popup')
    const fail = () => {
      const event = new Event('unhandledrejection') as Event & {
        reason: unknown
      }
      event.reason = new Error('x')
      window.dispatchEvent(event)
    }

    fail()
    const first = await sentEvents(reporting!.fetchMock, 1)
    expect(first[0].user).toEqual({ id: 'user-a' })

    storageListeners.forEach(listener =>
      listener({ [OWNER_KEY]: { newValue: null } }, 'session')
    )
    fail()
    const both = await sentEvents(reporting!.fetchMock, 2)
    expect(both[1].user).toBeUndefined()
  })

  describe('user lookup deadline', () => {
    const DEADLINE_MS = 2000

    // Holds back the 2s deadline timer so the test fires it by hand; every
    // other timer (the SDK's, sentEvents' polling) stays real.
    function holdDeadline() {
      const realSetTimeout = globalThis.setTimeout
      let fire: (() => void) | undefined
      jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
        handler: () => void,
        delay?: number,
        ...rest: unknown[]
      ) => {
        if (delay === DEADLINE_MS) {
          fire = handler
          return 0 as unknown as ReturnType<typeof setTimeout>
        }
        return realSetTimeout(handler, delay, ...rest)
      }) as typeof setTimeout)
      return {
        async armed() {
          for (let i = 0; i < 200 && !fire; i++) {
            await new Promise(resolve => realSetTimeout(resolve, 5))
          }
          expect(fire).toBeDefined()
        },
        fire: () => fire!(),
      }
    }

    it('sends the event without a user when the lookup never settles', async () => {
      const { createErrorReporter } = await load()
      const deadline = holdDeadline()
      const reporter = createErrorReporter(
        'worker',
        () => new Promise<string | null>(() => {}),
        () => import('@sentry/browser')
      )

      reporter.report(new Error('x'), 'auto.worker.onmessage')
      await deadline.armed()
      deadline.fire()

      const events = await sentEvents(reporting!.fetchMock, 1)
      expect(events).toHaveLength(1)
      expect(events[0].user).toBeUndefined()
    })

    it('keeps the user when the lookup settles before the deadline', async () => {
      const { createErrorReporter } = await load()
      const deadline = holdDeadline()
      let settle!: (id: string) => void
      const reporter = createErrorReporter(
        'worker',
        () => new Promise<string | null>(resolve => (settle = resolve)),
        () => import('@sentry/browser')
      )

      reporter.report(new Error('x'), 'auto.worker.onmessage')
      await deadline.armed()
      settle('user-a')
      deadline.fire()

      const events = await sentEvents(reporting!.fetchMock, 1)
      expect(events).toHaveLength(1)
      expect(events[0].user).toEqual({ id: 'user-a' })
    })
  })
})

describe('page error reporting, disabled', () => {
  it('constructs no client, loads no SDK and sends nothing', async () => {
    const sdkLoaded = jest.fn()
    jest.doMock('@sentry/browser', () => {
      sdkLoaded()
      return {}
    })
    const fetchMock = jest.fn()
    const realFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const { createReportingRoot } = await load('user-a')
    const root = createReportingRoot(container, 'popup')

    await act(async () => root.render('ok'))
    const event = new Event('unhandledrejection') as Event & { reason: unknown }
    event.reason = new Error('x')
    window.dispatchEvent(event)
    await new Promise(resolve => setTimeout(resolve, 30))
    globalThis.fetch = realFetch

    expect(sdkLoaded).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(added.filter(([type]) => type === 'unhandledrejection')).toEqual([])
    expect(storageListeners).toEqual([])
  })
})
