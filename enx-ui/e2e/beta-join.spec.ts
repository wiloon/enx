import { test, expect, skipWithoutLogin } from './fixtures'
import type { MeData } from '@/types'

// The closed-beta claim page (ADR-102 Decision 6) through the production
// route. Every /api call is stubbed.

const RETURN_PATH = '/join/abc'

const me: MeData = {
  id: 'reader',
  name: 'Reader',
  email: 'reader@example.com',
  status: 'active',
  isAdmin: false,
  avatarUrl: '',
  createdAt: '2026-01-01T00:00:00Z',
  betaPrograms: [],
}

test('a signed-out visitor sees the invite and Create account carries the claim return path', async ({
  page,
}) => {
  let signedInRequests = 0
  await page.route('**/api/beta/invites/**', (route) => {
    signedInRequests++
    return route.abort()
  })
  await page.route('**/api/beta/invite-previews/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        state: 'claimable',
        programName: 'Spring beta',
        credits: 1200,
      }),
    })
  )

  await page.goto(RETURN_PATH)
  await expect(page.getByText('Spring beta')).toBeVisible()
  await expect(
    page.getByText(
      '1,200 credits that never expire and pay for the AI features'
    )
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Join the beta' })).toHaveCount(
    0
  )
  await page.getByRole('link', { name: 'Create account', exact: true }).click()

  await expect(page).toHaveURL(/\/sign-up/)
  const redirect = new URL(page.url()).searchParams.get('redirect_url')
  expect(redirect).toBe(RETURN_PATH)
  expect(signedInRequests).toBe(0)
})

test.describe('signed in', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('claims the invite, shows the credits and Set up Catglish reaches /welcome', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    let joined = false
    const json = (body: unknown, status = 200) => ({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
    await page.route('**/api/me', (route) =>
      route.fulfill(
        json({
          success: true,
          ...me,
          betaPrograms: joined ? ['Spring beta'] : [],
        })
      )
    )
    await page.route('**/api/version', (route) =>
      route.fulfill(
        json({ success: true, version: 'e2e', commit: '', build_time: '' })
      )
    )
    await page.route('**/api/beta/invites/**', (route) => {
      if (route.request().method() === 'POST') {
        joined = true
        return route.fulfill(
          json({
            success: true,
            creditsGranted: 1200,
            membership: {
              id: 'm1',
              programName: 'Spring beta',
              creditsGranted: 1200,
              startedAt: 0,
            },
          })
        )
      }
      return route.fulfill(
        json({
          success: true,
          state: 'claimable',
          programName: 'Spring beta',
          credits: 1200,
        })
      )
    })
    await page.route('**/api/billing/me', (route) =>
      route.fulfill(
        json({
          success: true,
          subscription: { status: 'none', plan: '', currentPeriodEnd: 0 },
          credits: {
            subscriptionBalance: 0,
            topupBalance: 0,
            trialBalance: 0,
            trialExpiresAt: null,
          },
        })
      )
    )
    await page.route('**/api/referral/me', (route) =>
      route.fulfill(
        json({
          success: true,
          code: 'X',
          link: 'https://example.com/r/X',
          invited: 0,
          paid: 0,
          pendingRewards: [],
          totalEarned: 0,
        })
      )
    )

    await page.goto(RETURN_PATH)
    await expect(page.getByText('Spring beta')).toBeVisible()
    await page.getByRole('button', { name: 'Join the beta' }).click()
    await expect(
      page.getByText('1,200 credits were added to your account.')
    ).toBeVisible()

    await page.getByRole('link', { name: 'Set up Catglish' }).click()
    await expect(page).toHaveURL(/\/welcome$/)
  })
})
