// Test helpers for error reporting (src/lib/errorReporting.ts): turn it on the
// way the specs describe (the build flag plus a DSN), and read what it sent
// from a mocked fetch, so no test reaches the network.

const DSN = 'http://test@localhost:8766/1'

export interface SentEvent {
  tags?: Record<string, string>
  user?: { id: string }
  release?: string
  environment?: string
  sdk?: { settings?: { infer_ip?: string } }
  exception?: {
    values: { mechanism?: { type: string }; value: string }[]
  }
}

type SentryGlobal = { __SENTRY_ENABLED__?: unknown }

/** Enables reporting and mocks fetch; call `restore` afterwards. */
export function enableReporting() {
  const g = globalThis as SentryGlobal & { fetch?: unknown }
  const before = {
    flag: g.__SENTRY_ENABLED__,
    dsn: process.env.VITE_SENTRY_DSN,
    fetch: g.fetch,
  }
  const fetchMock = jest.fn(async () => ({
    status: 200,
    headers: { get: () => null },
  }))
  g.__SENTRY_ENABLED__ = true
  process.env.VITE_SENTRY_DSN = DSN
  g.fetch = fetchMock
  return {
    fetchMock,
    restore() {
      if (before.flag === undefined) delete g.__SENTRY_ENABLED__
      else g.__SENTRY_ENABLED__ = before.flag
      if (before.dsn === undefined) delete process.env.VITE_SENTRY_DSN
      else process.env.VITE_SENTRY_DSN = before.dsn
      g.fetch = before.fetch
    },
  }
}

function eventsIn(fetchMock: jest.Mock): SentEvent[] {
  return fetchMock.mock.calls.flatMap(call => {
    const body = (call as unknown as [string, { body: string | Uint8Array }])[1]
      .body
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body)
    const lines = text.split('\n')
    return lines[1]?.includes('"type":"event"') ? [JSON.parse(lines[2])] : []
  })
}

/** Waits until `count` events were sent (and no more arrive), then returns them. */
export async function sentEvents(
  fetchMock: jest.Mock,
  count: number
): Promise<SentEvent[]> {
  for (let i = 0; i < 200 && eventsIn(fetchMock).length < count; i++) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await new Promise(resolve => setTimeout(resolve, 20))
  return eventsIn(fetchMock)
}

/**
 * Like `sentEvents`, for the content script: its client never fetches, it
 * hands each envelope to the worker as a `SENTRY_ENVELOPE` message. `messages`
 * returns every message sent so far; the envelopes in them are read as the
 * fetch calls the worker would make.
 */
export async function sentEnvelopeEvents(
  messages: () => unknown[],
  count: number
): Promise<SentEvent[]> {
  const asFetchCalls = () => {
    const fetchLike = jest.fn()
    for (const message of messages()) {
      const { type, envelope } = message as { type?: string; envelope?: unknown }
      if (type !== 'SENTRY_ENVELOPE') continue
      const [headers, items] = envelope as [unknown, [unknown, unknown][]]
      const lines = [JSON.stringify(headers)]
      for (const [itemHeader, payload] of items) {
        lines.push(JSON.stringify(itemHeader), JSON.stringify(payload))
      }
      fetchLike('', { body: lines.join('\n') })
    }
    return fetchLike
  }
  for (let i = 0; i < 200 && eventsIn(asFetchCalls()).length < count; i++) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  await new Promise(resolve => setTimeout(resolve, 20))
  return eventsIn(asFetchCalls())
}

export const mechanismOf = (event: SentEvent) =>
  event.exception?.values[0]?.mechanism?.type
