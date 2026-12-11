/**
 * @jest-environment node
 */
import { withServerEnv } from '@/test/serverEnv'

const DSN = 'https://key@o1.ingest.sentry.io/2'

type SentEvent = {
  release?: string
  transaction?: string
  request?: { url?: string }
  exception?: { values?: { type?: string; value?: string }[] }
}

// The real SDK, with the network replaced by a transport that records events.
const mockSent: SentEvent[] = []
const mockLoaded = jest.fn()
jest.mock('@sentry/nextjs', () => {
  mockLoaded()
  const actual = jest.requireActual('@sentry/nextjs')
  return {
    ...actual,
    init: (options: Record<string, unknown>) =>
      actual.init({
        ...options,
        transport: () => ({
          send: async (envelope: unknown[]) => {
            const items = envelope[1] as [{ type: string }, SentEvent][]
            for (const [header, payload] of items) {
              if (header.type === 'event') mockSent.push(payload)
            }
            return {}
          },
          flush: async () => true,
        }),
      }),
  }
})

const REQUEST = {
  path: '/join/secret-token-123?email=a@b.com',
  method: 'GET',
  headers: {},
}
const CONTEXT = {
  routerKind: 'App Router',
  routePath: '/join/[token]',
  routeType: 'render',
  renderSource: 'react-server-components',
} as const

describe('instrumentation.ts', () => {
  beforeEach(() => {
    jest.resetModules()
    mockSent.length = 0
    mockLoaded.mockClear()
    // The Node SDK warns that its module hooks do not work inside Jest.
    jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  describe('with a DSN', () => {
    withServerEnv({ SENTRY_DSN: DSN, ENX_VERSION: 'v-test' })

    it('delivers one filtered event for a request error', async () => {
      const { register, onRequestError } = await import('../instrumentation')

      register()
      await onRequestError(
        new Error('private text typed by a user'),
        REQUEST,
        CONTEXT
      )
      const { flush } = await import('@sentry/nextjs')
      await flush(2000)

      expect(mockSent).toHaveLength(1)
      const [event] = mockSent
      expect(event.release).toBe('v-test')
      expect(event.exception?.values?.[0]).toEqual(
        expect.objectContaining({ type: 'Error' })
      )
      expect(event.exception?.values?.[0].value).toBe('error message removed')
      // Only the route pattern identifies the page: no URL, no token.
      expect(event.transaction).toBe('/join/[token]')
      expect(event.request).not.toHaveProperty('url')
      expect(JSON.stringify(event)).not.toContain('private text')
      expect(JSON.stringify(event)).not.toContain('secret-token-123')
      expect(JSON.stringify(event)).not.toContain('a@b.com')
    })

    it('runs the real client with tracing off', async () => {
      const { register } = await import('../instrumentation')

      register()
      const { getClient, flush } = await import('@sentry/nextjs')
      await flush(2000)

      const client = getClient()
      const options = client?.getOptions()
      expect(options?.tracesSampleRate).toBeUndefined()
      expect(options?.tracesSampler).toBeUndefined()
      // Set by the SDK only when it installs its OpenTelemetry tracer.
      expect(process.env.NEXT_OTEL_FETCH_DISABLED).toBeUndefined()
      for (const name of ['Prisma', 'BrowserTracing']) {
        expect(client?.getIntegrationByName(name)).toBeUndefined()
      }
    })
  })

  describe('without a DSN', () => {
    withServerEnv({ SENTRY_DSN: '' })

    it('never loads the SDK and sends nothing', async () => {
      const { register, onRequestError } = await import('../instrumentation')

      register()
      await onRequestError(new Error('boom'), REQUEST, CONTEXT)

      expect(mockLoaded).not.toHaveBeenCalled()
      expect(mockSent).toHaveLength(0)
    })
  })
})
