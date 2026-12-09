import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'

// The public /beta page through the production route, signed out. Every /api
// call is stubbed.

const AMOUNT = /^300 free credits, added to your account/
const NO_AMOUNT =
  /^Free credits, added to your account.*Your invite shows how many/
const AMOUNT_ZH = /^300 免费积分/
const NO_AMOUNT_ZH = /^加入后立即发放免费积分到你的账户，具体数量见你的邀请/

const PAGES = [
  { path: '/beta', amount: AMOUNT, none: NO_AMOUNT },
  { path: '/zh/beta', amount: AMOUNT_ZH, none: NO_AMOUNT_ZH },
] as const

async function stubPreview(
  page: Page,
  body: Record<string, unknown> | 'abort'
) {
  await page.route('**/api/beta/invite-previews/**', (route) =>
    body === 'abort'
      ? route.abort()
      : route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, ...body }),
        })
  )
}

for (const { path, amount, none } of PAGES) {
  test.describe(path, () => {
    test('shows the amount for a claimable invite', async ({ page }) => {
      await stubPreview(page, { state: 'claimable', credits: 300 })
      await page.goto(`${path}?invite=abc`)
      await expect(page.getByText(amount)).toBeVisible()
    })

    test('shows no amount without an invite', async ({ page }) => {
      let requests = 0
      await page.route('**/api/beta/invite-previews/**', (route) => {
        requests++
        return route.abort()
      })
      await page.goto(path)
      await expect(page.getByText(none)).toBeVisible()
      expect(requests).toBe(0)
    })

    for (const [name, body] of [
      ['not_found', { state: 'not_found' }],
      ['expired', { state: 'expired', credits: 300 }],
      ['an aborted request', 'abort'],
    ] as const) {
      test(`shows no amount for ${name}`, async ({ page }) => {
        await stubPreview(page, body)
        const answered =
          body === 'abort'
            ? page.waitForEvent('requestfailed', (r) =>
                r.url().includes('/api/beta/invite-previews/')
              )
            : page.waitForResponse('**/api/beta/invite-previews/**')
        await page.goto(`${path}?invite=abc`)
        await answered
        await expect(page.getByText(none)).toBeVisible()
        await expect(page.getByText(amount)).toHaveCount(0)
      })
    }

    test('links the install guides, and shows the Telegram and founding lines', async ({
      page,
    }) => {
      await page.goto(path)
      const main = page.getByRole('main')
      await expect(main.locator('a[href="/welcome"]')).toBeVisible()
      await expect(main.locator('a[href="/help/install"]')).toBeVisible()
      await expect(main.getByText(/Telegram/).first()).toBeVisible()
      await expect(main.locator('a[href*="t.me"]')).toHaveCount(0)
      await expect(
        main.getByText(/founding-member|创始成员/).first()
      ).toBeVisible()
    })
  })
}
