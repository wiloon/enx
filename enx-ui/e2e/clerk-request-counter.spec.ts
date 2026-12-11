// Probe for the Clerk request counter (fixtures.ts). No credentials and no real
// app: the base URL serves test-owned HTML and both hosts are stubbed.

import type { BrowserContext, Page } from '@playwright/test'
import { clerkFrontendHost } from './clerk-publishable-key'
import { countClerkRequests } from './clerk-requests'
import { expect, test } from './fixtures'

const CLERK_HOST = clerkFrontendHost()
const OTHER_HOST = 'other.example.test'

async function stubHosts(
  target: Page | BrowserContext,
  origin: string
): Promise<void> {
  await target.route(`${origin}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>probe</title><p>probe</p>',
    })
  )
  await target.route(
    (url) => url.hostname === CLERK_HOST || url.hostname === OTHER_HOST,
    (route) =>
      route.fulfill({
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: '{}',
      })
  )
}

// One matching request among three lookalikes.
async function fetchProbeRequests(page: Page): Promise<void> {
  await page.goto('/')
  await page.evaluate(
    async ([clerk, other]) => {
      await fetch(`https://${clerk}/v1/client?x=1`)
      await fetch(`https://${clerk}/v1/client`, { method: 'POST' })
      await fetch(`https://${other}/v1/client`)
    },
    [CLERK_HOST, OTHER_HOST]
  )
}

test('counts only GET /v1/client on the Clerk host in the fixture context', async ({
  page,
  baseURL,
  clerkRequests,
}) => {
  await stubHosts(page, baseURL!)
  await fetchProbeRequests(page)
  expect(clerkRequests.count).toBe(1)
})

test('counts a manual context registered with countClerkRequests', async ({
  browser,
  baseURL,
  clerkRequests,
}) => {
  const context = await browser.newContext({ baseURL })
  countClerkRequests(context, clerkRequests)
  await stubHosts(context, baseURL!)
  const page = await context.newPage()
  await fetchProbeRequests(page)
  expect(clerkRequests.count).toBe(1)
  await context.close()
})
