import { act } from 'react'
import {
  enableReporting,
  sentEnvelopeEvents,
  type SentEvent,
} from '@/test/sentryProbe'

const EXTENSION_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const OWN_FRAME = `    at run (chrome-extension://${EXTENSION_ID}/assets/Ab1_x9Zq.js:1:1)`
const HOST_FRAME = '    at run (https://host.example/app.js:1:1)'

type Started = ReturnType<
  typeof import('../contentErrorReporting').startContentErrorReporting
>

let reporting: ReturnType<typeof enableReporting> | undefined
let added: [string, EventListener][] = []
let sendMessage: jest.Mock

// The content script's client never fetches: its envelopes leave through
// chrome.runtime.sendMessage for the worker.
async function eventsSent(count: number): Promise<SentEvent[]> {
  const events = await sentEnvelopeEvents(
    () => sendMessage.mock.calls.map(([message]) => message),
    count
  )
  expect(reporting!.fetchMock).not.toHaveBeenCalled()
  return events
}

async function start(): Promise<Started> {
  jest.resetModules()
  // jscpd:ignore-start (window listener recorder so afterEach can remove them; same as errorReporting.test.tsx)
  const realAdd = window.addEventListener.bind(window)
  jest.spyOn(window, 'addEventListener').mockImplementation(((
    type: string,
    listener: EventListener
  ) => {
    added.push([type, listener])
    realAdd(type, listener)
  }) as typeof window.addEventListener)
  // jscpd:ignore-end (window listener recorder so afterEach can remove them; same as errorReporting.test.tsx)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  const { startContentErrorReporting } = await import('../contentErrorReporting')
  return startContentErrorReporting()
}

function rejectWith(reason: unknown) {
  const event = new Event('unhandledrejection') as Event & { reason: unknown }
  event.reason = reason
  window.dispatchEvent(event)
}

const errorWithStack = (frame: string) =>
  Object.assign(new Error('enx-secret-phrase'), {
    stack: `Error: enx-secret-phrase\n${frame}`,
  })

beforeEach(() => {
  ;(chrome.runtime as { id?: string }).id = EXTENSION_ID
  sendMessage = chrome.runtime.sendMessage as jest.Mock
  sendMessage.mockReset()
  sendMessage.mockResolvedValue(undefined)
})

afterEach(() => {
  reporting?.restore()
  reporting = undefined
  jest.restoreAllMocks()
  for (const [type, listener] of added) {
    window.removeEventListener(type, listener)
  }
  added = []
})

describe('content script error reporting, enabled', () => {
  beforeEach(() => {
    reporting = enableReporting()
  })

  it('reports an unhandled rejection that has an own-extension frame', async () => {
    await start()

    rejectWith(errorWithStack(OWN_FRAME))

    const events = await eventsSent(1)
    expect(events).toHaveLength(1)
    expect(events[0].tags?.context).toBe('content')
    // jscpd:ignore-start (ADR-117 privacy assertions, same release/no-IP/no-secret contract as the page reporter test)
    expect(events[0].release).toBe('chrome-v1.2.3')
    // ADR-117: no IP, so the SDK must not ask Relay to infer it.
    expect(events[0].sdk?.settings?.infer_ip).toBe('never')
    expect(JSON.stringify(events)).not.toContain('enx-secret-phrase')
    // jscpd:ignore-end (ADR-117 privacy assertions, same release/no-IP/no-secret contract as the page reporter test)
  })

  it('reports an error event that has an own-extension frame', async () => {
    await start()

    const error = errorWithStack(OWN_FRAME)
    window.dispatchEvent(new ErrorEvent('error', { error }))

    expect(await eventsSent(1)).toHaveLength(1)
  })

  it('captures nothing from host-page errors', async () => {
    await start()

    rejectWith(errorWithStack(HOST_FRAME))
    rejectWith('a string reason')
    rejectWith(
      errorWithStack(
        `Error: chrome-extension://${EXTENSION_ID}/ is only in the message\n${HOST_FRAME}`
      )
    )
    window.dispatchEvent(
      new ErrorEvent('error', { error: errorWithStack(HOST_FRAME) })
    )
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }))

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('reports a render error once and renders nothing in its place', async () => {
    const root = (await start()).createRoot(
      document.body.appendChild(document.createElement('div'))
    )
    const Throws = (): never => {
      throw new Error('enx-secret-phrase')
    }

    await act(async () => root.render(<Throws />))

    const events = await eventsSent(1)
    expect(events).toHaveLength(1)
    expect(events[0].tags?.context).toBe('content')
    expect(document.body.textContent).toBe('')
  })
})

describe('content script error reporting, disabled', () => {
  it('installs no listener and sends nothing', async () => {
    const sdkLoaded = jest.fn()
    jest.doMock('@sentry/browser', () => {
      sdkLoaded()
      return {}
    })
    const root = (await start()).createRoot(document.createElement('div'))

    await act(async () => root.render('ok'))
    rejectWith(errorWithStack(OWN_FRAME))
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(sdkLoaded).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(added.filter(([type]) => type === 'unhandledrejection')).toEqual([])
    expect(added.filter(([type]) => type === 'error')).toEqual([])
  })
})
