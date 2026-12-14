import { type Page, type Route } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import type { BillingMeData } from '@/types'
import { setDark, tokenColour } from './theme'

// Coverage for the three billing UI pages (/billing, /billing/success,
// /billing/cancel). The Stripe-facing backend (enx-api/billing/**) already has
// Go unit/integration tests; here every /api/billing/** call is stubbed with
// page.route and we assert only what the UI does with each response: renders
// status, gates the buttons, surfaces errors, and hands the browser off to
// Stripe Checkout / the billing portal.
//
// The API client is same-origin (/api/*, proxied by next.config.ts rewrites),
// so page.route stubs intercept it directly; the stubs also send permissive
// CORS headers, harmless now but kept for cross-origin runs.

const CHECKOUT_URL = 'https://checkout.stripe.test/c/pay/cs_test_123'
const PORTAL_URL = 'https://billing.stripe.test/p/session/bps_test_123'

const SUPPORT_HINT = 'If this keeps happening, contact support@catglish.com.'

const freeUser: BillingMeData = {
  subscription: { status: 'none', plan: '', currentPeriodEnd: 0 },
  credits: {
    subscriptionBalance: 0,
    topupBalance: 0,
    trialBalance: 0,
    trialExpiresAt: null,
  },
}

const activeProPlus: BillingMeData = {
  subscription: {
    status: 'active',
    plan: 'pro-plus',
    currentPeriodEnd: 1893456000,
  },
  credits: {
    subscriptionBalance: 1200,
    topupBalance: 300,
    trialBalance: 0,
    trialExpiresAt: null,
  },
}

const pastDue: BillingMeData = {
  subscription: {
    status: 'past_due',
    plan: 'pro',
    currentPeriodEnd: 1893456000,
  },
  credits: {
    subscriptionBalance: 0,
    topupBalance: 40,
    trialBalance: 0,
    trialExpiresAt: null,
  },
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'authorization,content-type',
}

function jsonResponse(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

interface BillingStubs {
  me?: () => { status: number; body: unknown }
  checkoutSubscription?: (payload: unknown) => { status: number; body: unknown }
  checkoutTopup?: (payload: unknown) => { status: number; body: unknown }
  planChange?: (payload: unknown) => { status: number; body: unknown }
  support?: (payload: unknown) => { status: number; body: unknown }
  portal?: () => { status: number; body: unknown }
}

// installs a single dispatcher for every /api/billing/** request. Handlers that
// aren't provided fall through to a 500 so an unexpected call fails loudly.
async function stubBilling(page: Page, stubs: BillingStubs) {
  await page.route('**/api/billing/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS, body: '' })
    }
    const path = new URL(req.url()).pathname
    let payload: unknown
    try {
      payload = req.postData() ? req.postDataJSON() : undefined
    } catch {
      payload = undefined
    }

    if (path.endsWith('/api/billing/me') && stubs.me) {
      const { status, body } = stubs.me()
      return jsonResponse(route, status, body)
    }
    if (
      path.endsWith('/api/billing/checkout/subscription') &&
      stubs.checkoutSubscription
    ) {
      const { status, body } = stubs.checkoutSubscription(payload)
      return jsonResponse(route, status, body)
    }
    if (path.endsWith('/api/billing/checkout/topup') && stubs.checkoutTopup) {
      const { status, body } = stubs.checkoutTopup(payload)
      return jsonResponse(route, status, body)
    }
    if (path.endsWith('/api/billing/portal/plan-change') && stubs.planChange) {
      const { status, body } = stubs.planChange(payload)
      return jsonResponse(route, status, body)
    }
    if (path.endsWith('/api/billing/support') && stubs.support) {
      const { status, body } = stubs.support(payload)
      return jsonResponse(route, status, body)
    }
    if (path.endsWith('/api/billing/portal') && stubs.portal) {
      const { status, body } = stubs.portal()
      return jsonResponse(route, status, body)
    }
    return jsonResponse(route, 500, {
      error: `unstubbed billing call: ${req.method()} ${path}`,
    })
  })
}

// /billing for an active Pro+ subscriber, once the page has loaded.
async function openBillingAsProPlus(page: Page) {
  await stubBilling(page, {
    me: () => ({ status: 200, body: activeProPlus }),
  })
  await page.goto('/billing')
  await expect(page.getByText('Pro+ member')).toBeVisible()
}

// Fulfil the top-level navigation that window.location.href triggers, so a test
// can assert the browser actually left for Stripe.
async function stubStripeRedirects(page: Page) {
  for (const glob of [
    'https://checkout.stripe.test/**',
    'https://billing.stripe.test/**',
  ]) {
    await page.route(glob, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><body><h1>Stripe stub</h1></body></html>',
      })
    )
  }
}

// Every /billing* route sits behind Clerk, so each test signs in first as the
// dev-instance test user (ADR-120); the billing API itself stays stubbed.
test.describe('billing (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)
  test.beforeEach(async ({ signedIn }) => signedIn)

  const card = (page: Page, text: string) =>
    page.locator('[data-slot="card"]').filter({ hasText: text })

  test.describe('/billing', () => {
    test('free user sees "Free user", the plan tiers by default, and top-up options behind the tab', async ({
      page,
    }) => {
      await stubBilling(page, { me: () => ({ status: 200, body: freeUser }) })
      await page.goto('/billing')

      await expect(
        page.getByRole('heading', { level: 1, name: 'Billing' })
      ).toBeVisible()
      await expect(page.getByText('Free user')).toBeVisible()

      // Prices come from plans.ts and must mirror the Stripe catalog; see the
      // comment there. 'enx Max' was stale -- the card is 'Catglish Max'.
      await expect(card(page, 'Catglish Pro+')).toContainText('$9.99/mo')
      await expect(card(page, 'Catglish Max')).toContainText('$19.99/mo')
      // creditsLabel already carries its unit; the page once appended another
      // ("500 credits/mo credits per period").
      await expect(card(page, 'Catglish Pro+')).toContainText(
        '1,500 credits/mo'
      )
      await expect(card(page, 'Catglish Pro+')).not.toContainText(
        'credits/mo credits'
      )
      await expect(
        page.getByRole('button', { name: 'Subscribe', exact: true })
      ).toHaveCount(3)

      // The monthly-subscription tab is the default; top-ups sit behind the
      // second tab.
      await expect(
        page.getByRole('tab', { name: 'Monthly subscription' })
      ).toHaveAttribute('aria-selected', 'true')
      await expect(
        page.getByRole('button', { name: 'Buy', exact: true })
      ).toHaveCount(0)

      await page.getByRole('tab', { name: 'One-time credits' }).click()
      await expect(
        page.getByRole('button', { name: 'Buy', exact: true })
      ).toHaveCount(3)
      await expect(
        page.getByRole('button', { name: 'Subscribe', exact: true })
      ).toHaveCount(0)

      // No billing-portal button until there is a subscription.
      await expect(
        page.getByRole('button', { name: 'Manage subscription / billing' })
      ).toHaveCount(0)
    })

    test('Subscribe, the selected tab and the active badge are brand coloured', async ({
      page,
    }) => {
      await openBillingAsProPlus(page)

      const brand = await tokenColour(page, '--brand')
      const css = (locator: ReturnType<Page['locator']>, prop: string) =>
        locator.evaluate(
          (el, p) => getComputedStyle(el).getPropertyValue(p),
          prop
        )

      expect(
        await css(
          page
            .getByRole('button', { name: 'Current plan', exact: true })
            .first(),
          'background-color'
        )
      ).toBe(brand)
      expect(
        await css(
          page.getByRole('tab', { name: 'Monthly subscription' }),
          'color'
        )
      ).toBe(brand)
      expect(await css(page.getByText('Pro+ member'), 'background-color')).toBe(
        brand
      )
    })

    test('active subscriber sees balances, the portal button, and the current tier', async ({
      page,
    }) => {
      await openBillingAsProPlus(page)
      await expect(card(page, 'Subscription credit balance')).toContainText(
        '1200'
      )
      await expect(card(page, 'Top-up credit balance')).toContainText('300')

      await expect(
        page.getByRole('button', { name: 'Manage subscription / billing' })
      ).toBeVisible()

      const subscribeButtons = page.getByRole('button', {
        name: 'Current plan',
        exact: true,
      })
      await expect(subscribeButtons).toHaveCount(1)
      await expect(subscribeButtons.first()).toBeDisabled()
    })

    test('past_due subscriber reaches the Stripe billing portal', async ({
      page,
    }) => {
      let portalRequested = false
      await stubBilling(page, {
        me: () => ({ status: 200, body: pastDue }),
        portal: () => {
          portalRequested = true
          return { status: 200, body: { url: PORTAL_URL } }
        },
      })
      await stubStripeRedirects(page)

      await page.goto('/billing')
      await expect(page.getByText('Subscription past due')).toBeVisible()

      await page
        .getByRole('button', { name: 'Manage subscription / billing' })
        .click()
      await page.waitForURL('https://billing.stripe.test/**')
      expect(portalRequested).toBe(true)
    })

    test('subscribing sends the chosen plan and redirects to Stripe Checkout', async ({
      page,
    }) => {
      let sentPlan: unknown
      await stubBilling(page, {
        me: () => ({ status: 200, body: freeUser }),
        checkoutSubscription: (payload) => {
          sentPlan = payload
          return { status: 200, body: { url: CHECKOUT_URL } }
        },
      })
      await stubStripeRedirects(page)

      await page.goto('/billing')
      await card(page, 'Catglish Pro+')
        .getByRole('button', { name: 'Subscribe', exact: true })
        .click()

      await page.waitForURL('https://checkout.stripe.test/**')
      expect(sentPlan).toEqual({ plan: 'pro-plus' })
    })

    test('buying a top-up sends the chosen tier and redirects to Stripe Checkout', async ({
      page,
    }) => {
      let sentTier: unknown
      await stubBilling(page, {
        me: () => ({ status: 200, body: freeUser }),
        checkoutTopup: (payload) => {
          sentTier = payload
          return { status: 200, body: { url: CHECKOUT_URL } }
        },
      })
      await stubStripeRedirects(page)

      await page.goto('/billing')
      await page.getByRole('tab', { name: 'One-time credits' }).click()
      await card(page, 'Small top-up')
        .getByRole('button', { name: 'Buy', exact: true })
        .click()

      await page.waitForURL('https://checkout.stripe.test/**')
      expect(sentTier).toEqual({ tier: 'small' })
    })

    test('a failed checkout shows an error banner and re-enables the button', async ({
      page,
    }) => {
      await stubBilling(page, {
        me: () => ({ status: 200, body: freeUser }),
        checkoutSubscription: () => ({
          status: 503,
          body: { message: 'Checkout is temporarily unavailable' },
        }),
      })

      await page.goto('/billing')
      const button = card(page, 'Catglish Pro+').getByRole('button', {
        name: 'Subscribe',
        exact: true,
      })
      await button.click()

      await expect(
        page
          .getByRole('main')
          .getByText(`Checkout is temporarily unavailable. ${SUPPORT_HINT}`, {
            exact: true,
          })
      ).toBeVisible()
      await expect(page).toHaveURL(/\/billing$/)
      await expect(button).toBeEnabled()
    })

    test('an internal checkout error shows generic recovery guidance', async ({
      page,
    }) => {
      await stubBilling(page, {
        me: () => ({ status: 200, body: freeUser }),
        checkoutSubscription: () => ({
          status: 503,
          body: { error: 'stripe upstream connection failed' },
        }),
      })

      await page.goto('/billing')
      const button = card(page, 'Catglish Pro+').getByRole('button', {
        name: 'Subscribe',
        exact: true,
      })
      await button.click()

      const billing = page.getByRole('main')
      await expect(
        billing.getByText(
          `Something went wrong on our end. Refresh the page, or try again in a few minutes. ${SUPPORT_HINT}`,
          { exact: true }
        )
      ).toBeVisible()
      await expect(
        billing.getByText('stripe upstream connection failed', { exact: true })
      ).toHaveCount(0)
      await expect(page).toHaveURL(/\/billing$/)
      await expect(button).toBeEnabled()
    })

    test('a failed billing-status load surfaces the error instead of a badge', async ({
      page,
    }) => {
      await stubBilling(page, {
        me: () => ({
          status: 500,
          body: { message: 'Billing is temporarily unavailable' },
        }),
      })

      await page.goto('/billing')
      const status = card(page, 'Current status')
      await expect(
        status.getByText(
          `Billing is temporarily unavailable. ${SUPPORT_HINT}`,
          {
            exact: true,
          }
        )
      ).toBeVisible()
      await expect(status.getByText('Free user', { exact: true })).toHaveCount(
        0
      )
    })
  })

  test.describe('/billing/success', () => {
    test('explains the payment is still processing and links back to /billing', async ({
      page,
    }) => {
      await page.goto('/billing/success')

      await expect(
        page.getByText('Payment submitted', { exact: true })
      ).toBeVisible()
      await expect(
        page.getByText(
          "We're processing your payment. Your account status and credit balance usually update within a few seconds."
        )
      ).toBeVisible()
      await expect(
        page.getByRole('link', { name: 'Back to Billing' })
      ).toHaveAttribute('href', '/billing')
    })
  })

  test.describe('/billing/cancel', () => {
    test('reassures no charge was made and links back to /billing', async ({
      page,
    }) => {
      await page.goto('/billing/cancel')

      await expect(page.getByText('Canceled', { exact: true })).toBeVisible()
      await expect(
        page.getByText('Checkout was canceled and you were not charged.')
      ).toBeVisible()
      await expect(
        page.getByRole('link', { name: 'Back to Billing' })
      ).toHaveAttribute('href', '/billing')
    })
  })

  for (const theme of ['light', 'dark'] as const) {
    // Widths below 768px carry @mobile (paused, see #1913).
    for (const { width, tag } of [
      { width: 1280, tag: [] },
      { width: 375, tag: '@mobile' },
    ]) {
      test(
        `billing support: ${theme} at ${width}px, limit, overflow, error and success`,
        { tag },
        async ({ page }) => {
          await page.setViewportSize({ width, height: 900 })
          await page.emulateMedia({ colorScheme: theme })
          await page.addInitScript(
            (mode) => localStorage.setItem('theme', mode),
            theme
          )
          let attempts = 0
          let supportPayload: unknown
          let tier: unknown
          await stubBilling(page, {
            me: () => ({ status: 200, body: activeProPlus }),
            planChange: (payload) => {
              tier = payload
              return {
                status: 409,
                body: {
                  message: 'Contact billing support',
                  reason: 'subscription_conflict',
                  subscriptionId: 'sub_blocking',
                },
              }
            },
            support: (payload) => {
              supportPayload = payload
              attempts++
              return attempts === 1
                ? { status: 400, body: { message: 'Please try sending again' } }
                : {
                    status: 200,
                    body: {
                      message: 'Your request was received',
                      supportRequest: {
                        message: (payload as { message: string }).message,
                        sentAt: '2026-10-29T12:00:00Z',
                      },
                    },
                  }
            },
          })
          await page.route('**/api/me', (route) =>
            jsonResponse(route, 200, {
              id: 'test',
              name: 'Billing Tester',
              email: 'billing@example.com',
              status: 'active',
              isAdmin: false,
            })
          )
          await page.route('**/api/version', (route) =>
            jsonResponse(route, 200, { version: 'test' })
          )
          await page.goto('/billing')
          await setDark(page, theme === 'dark')
          await expect(page.locator('html')).toHaveClass(
            theme === 'dark' ? /dark/ : /^(?!.*dark)/
          )
          await page.getByRole('button', { name: 'Change plan' }).last().click()
          expect(tier).toEqual({ tier: 'max' })
          const input = page.getByRole('textbox', {
            name: 'Message to support',
          })
          const send = page.getByRole('button', { name: 'Send message' })
          await expect(input).toBeVisible()
          await expect(send).toBeDisabled()
          await input.fill('x'.repeat(1799))
          await expect(page.getByText(/characters$/)).toHaveCount(0)
          const message = 'Long support message.\n'.repeat(90).slice(0, 1900)
          await input.fill(message)
          await expect(page.getByText('1,900 / 2,000 characters')).toBeVisible()
          await expect(send).toBeEnabled()
          expect(
            await input.evaluate((el) => el.scrollHeight > el.clientHeight)
          ).toBe(true)
          const noOverflow = async () => {
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth
              )
            ).toBe(true)
          }
          await noOverflow()
          await input.fill('x'.repeat(2001))
          await expect(page.getByText('2,001 / 2,000 characters')).toHaveClass(
            /text-destructive/
          )
          await expect(send).toBeDisabled()
          await input.fill(message)
          await send.click()
          await expect(
            page
              .getByRole('alert')
              .filter({ hasText: 'Please try sending again' })
          ).toBeVisible()
          await expect(input).toHaveValue(message)
          await noOverflow()
          await input.fill('x'.repeat(1900))
          await send.click()
          await expect(
            page.getByText('Your request was received')
          ).toBeVisible()
          expect(supportPayload).toEqual({
            subscriptionId: 'sub_blocking',
            message: 'x'.repeat(1900),
          })
          await expect(input).toHaveCount(0)
          await noOverflow()
        }
      )
    }
  }
})
