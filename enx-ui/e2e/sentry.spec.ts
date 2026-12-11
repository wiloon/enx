import { expect, test, type Page } from '@playwright/test'
import { SENTRY_ORIGIN } from './e2e-projects'

// #1651 / ADR-117: an uncaught browser error reaches Sentry only on the server
// started with SENTRY_DSN (:3003), and what arrives carries no user content.
// The fake ingest records every event the browser sends.
const INGEST = 'http://127.0.0.1:18093/__ingest'

type IngestEvent = {
  release?: string
  request?: { url?: string }
}

async function ingested(page: Page): Promise<IngestEvent[]> {
  const res = await page.request.get(`${INGEST}/events`)
  return (await res.json()).events
}

// Throws an uncaught error whose message and the page title carry `marker`.
async function throwUncaught(page: Page, marker: string) {
  await page.evaluate((text) => {
    document.title = text
    setTimeout(() => {
      throw new Error(text)
    })
  }, marker)
}

function isSentryChunk(url: string): boolean {
  return /\/_next\/static\/.*sentry/i.test(url)
}

test.describe('error reporting', () => {
  test('sends one filtered event when a DSN is set', async ({ page }) => {
    const marker = 'MARKER-with-dsn-4f1c'
    const chunks: Promise<unknown>[] = []
    page.on('response', (res) => {
      if (isSentryChunk(res.url())) chunks.push(res.finished())
    })

    await page.goto(`${SENTRY_ORIGIN}/pricing?email=${marker}`)
    await expect.poll(() => chunks.length).toBeGreaterThan(0)
    await Promise.all(chunks)
    await page.waitForFunction(() => {
      const carrier = (window as unknown as Record<string, unknown>)
        .__SENTRY__ as Record<string, unknown> | undefined
      return Object.values(carrier ?? {}).some(
        (value) =>
          (
            value as {
              defaultCurrentScope?: { getClient?: () => unknown }
            } | null
          )?.defaultCurrentScope?.getClient?.() !== undefined
      )
    })

    await throwUncaught(page, marker)

    await expect.poll(async () => (await ingested(page)).length).toBe(1)
    const [event] = await ingested(page)
    expect(event.release).toBe('e2e-sentry')
    expect(event.request?.url).toBe(`${SENTRY_ORIGIN}/pricing`)
    expect(JSON.stringify(event)).not.toContain(marker)
  })

  test('sends nothing and loads no Sentry chunk without a DSN', async ({
    page,
    baseURL,
  }) => {
    const marker = 'MARKER-no-dsn-9b2e'
    const sentryUrls: string[] = []
    page.on('request', (req) => {
      if (isSentryChunk(req.url())) sentryUrls.push(req.url())
    })
    const before = (await ingested(page)).length

    await page.goto(`${baseURL}/pricing?email=${marker}`)
    await page.waitForLoadState('networkidle')
    await throwUncaught(page, marker)
    // Long enough for a reporting browser to have sent it.
    // eslint-disable-next-line no-restricted-syntax -- Fixed wait: proving nothing is sent has no event to wait for.
    await page.waitForTimeout(1500)

    expect(sentryUrls).toEqual([])
    expect((await ingested(page)).length).toBe(before)
  })
})
