// ADR-117: errors from the worker and the three extension pages reach a Sentry
// collector, with the message removed. The e2e build (dist-e2e) is stamped with
// E2E_SENTRY_DSN, project 1 on localhost:8766; this spec is that collector.
import { createServer, type Server } from 'http'
import { expect, test } from './fixtures'

const SECRET = 'enx-secret-phrase'

interface Envelope {
  projectId: string
  raw: string
  event?: {
    tags?: Record<string, string>
    release?: string
    exception?: { values: { value: string }[] }
  }
}

let collector: Server
let envelopes: Envelope[] = []

test.beforeAll(async () => {
  collector = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const lines = raw.split('\n')
      envelopes.push({
        projectId: /\/api\/(\d+)\/envelope/.exec(req.url ?? '')?.[1] ?? '',
        raw,
        event: lines[1]?.includes('"type":"event"')
          ? JSON.parse(lines[2])
          : undefined,
      })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
    })
  })
  await new Promise<void>(resolve => collector.listen(8766, 'localhost', resolve))
})

test.afterAll(async () => {
  await new Promise(resolve => collector.close(resolve))
})

test.beforeEach(() => {
  envelopes = []
})

const eventsFor = (context: string) =>
  envelopes.filter(
    e => e.projectId === '1' && e.event?.tags?.context === context
  )

async function expectOneEventPerFailure(
  context: string,
  fail: (kind: 'timeout' | 'rejection') => Promise<void>
) {
  for (const kind of ['timeout', 'rejection'] as const) {
    const before = eventsFor(context).length
    await fail(kind)
    await expect.poll(() => eventsFor(context).length).toBe(before + 1)
  }
  for (const { event } of eventsFor(context)) {
    expect(event?.release).toMatch(/^chrome-v/)
    expect(event?.exception?.values[0].value).toBe('error message removed')
  }
  expect(envelopes.some(e => e.raw.includes(SECRET))).toBe(false)
}

// Runs inside the context under test, so it must not use anything outside it.
const failIn = ([kind, secret]: readonly [string, string]) => {
  if (kind === 'timeout') {
    setTimeout(() => {
      throw new Error(secret)
    })
  } else {
    void Promise.reject(new Error(secret))
  }
}

test.describe('error reporting', () => {
  test('service worker', async ({ context, extensionId }) => {
    expect(extensionId).toBeTruthy()
    const [worker] = context.serviceWorkers()
    await expectOneEventPerFailure('worker', kind =>
      worker.evaluate(failIn, [kind, SECRET] as const)
    )
  })

  for (const [name, path] of [
    ['sidepanel', 'sidepanel.html?tabId=1'],
    ['popup', 'popup.html'],
    ['options', 'options.html'],
  ] as const) {
    test(name, async ({ page, extensionId }) => {
      await page.goto(`chrome-extension://${extensionId}/${path}`)
      await page.waitForLoadState('networkidle')
      await expectOneEventPerFailure(name, kind =>
        page.evaluate(failIn, [kind, SECRET] as const)
      )
    })
  }
})
