// ADR-117: errors from the worker and the three extension pages reach a Sentry
// collector, with the message removed. The e2e build (dist-e2e) is stamped with
// E2E_SENTRY_DSN, project 1 on localhost:8766; this spec is that collector.
import { createServer, type Server } from 'http'
import path from 'path'
import { fileURLToPath } from 'url'
import { build } from 'vite'
import { expect, test } from './fixtures'

const ENTRY = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../node_modules/@sentry/browser/build/npm/esm/prod/index.js'
)

// The real @sentry/browser SDK as one script that sets window.Sentry, the way
// a site that loads Sentry from a CDN has it. v11 ships no such file.
async function hostSentryBundle(): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      lib: { entry: ENTRY, name: 'Sentry', formats: ['iife'], fileName: 's' },
    },
  })
  const result = Array.isArray(built) ? built[0] : built
  if (!('output' in result)) throw new Error('no Sentry bundle was built')
  const [chunk] = result.output
  if (chunk.type !== 'chunk') throw new Error('no Sentry bundle was built')
  return chunk.code
}

const SECRET = 'enx-secret-phrase'
const QUERY_SECRET = 'enx-query-secret'
const FRAGMENT_SECRET = 'enx-fragment-secret'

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

  test('content script', async ({ context, page, extensionId }) => {
    const hostBundle = await hostSentryBundle()
    await page.route('**/sentry-host-bundle.js', route =>
      route.fulfill({ contentType: 'text/javascript', body: hostBundle })
    )
    const hostUrl = `/sentry-host-page.html?q=${QUERY_SECRET}#${FRAGMENT_SECRET}`
    await page.goto(hostUrl)
    // The highlight style tag is the content script's startup marker: its
    // error listeners exist once it is in the document.
    await page.waitForSelector('style[data-enx-highlight-styles]', {
      state: 'attached',
    })
    await page.locator('#target').dblclick()

    // The extension's isolated world in this page, found over CDP.
    const cdp = await context.newCDPSession(page)
    const isolated = new Promise<number>(resolve => {
      cdp.on('Runtime.executionContextCreated', ({ context: world }) => {
        if (
          world.auxData?.type === 'isolated' &&
          world.origin === `chrome-extension://${extensionId}`
        ) {
          resolve(world.id)
        }
      })
    })
    await cdp.send('Runtime.enable')
    await cdp.send('Runtime.evaluate', {
      contextId: await isolated,
      expression: `setTimeout(() => { throw new Error('${SECRET} enx-e2e-content') });\n//# sourceURL=chrome-extension://${extensionId}/e2e-content-trigger.js`,
    })

    await expect.poll(() => eventsFor('content').length).toBe(1)
    await expect
      .poll(() => envelopes.filter(e => e.projectId === '2').length)
      .toBeGreaterThan(0)
    // eslint-disable-next-line no-restricted-syntax -- Fixed wait: "no second envelope" has no event to wait for
    await page.waitForTimeout(500)

    expect(eventsFor('content')).toHaveLength(1)
    expect(eventsFor('content')[0].event?.release).toMatch(/^chrome-v/)
    const hostEnvelopes = envelopes.filter(e => e.projectId === '2')
    expect(hostEnvelopes.every(e => e.raw.includes('enx-host-page-error'))).toBe(
      true
    )
    expect(
      envelopes.some(
        e => e.projectId === '1' && e.raw.includes('enx-host-page-error')
      )
    ).toBe(false)
    expect(
      envelopes.some(
        e => e.projectId === '2' && e.raw.includes('enx-e2e-content')
      )
    ).toBe(false)

    // The host's own Sentry still works.
    const before = envelopes.filter(e => e.projectId === '2').length
    await page.evaluate(() =>
      (
        window as unknown as {
          Sentry: { captureException(error: unknown): void }
        }
      ).Sentry.captureException(new Error('enx-host-after'))
    )
    await expect
      .poll(() => envelopes.filter(e => e.projectId === '2').length)
      .toBe(before + 1)

    const forProject1 = envelopes.filter(e => e.projectId === '1')
    for (const secret of [
      SECRET,
      'harbour pilot',
      QUERY_SECRET,
      FRAGMENT_SECRET,
      'enxselectedword',
    ]) {
      expect(forProject1.some(e => e.raw.includes(secret))).toBe(false)
    }
  })
})
