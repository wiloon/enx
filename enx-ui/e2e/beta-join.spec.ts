import { test, expect, skipWithoutLogin } from './fixtures'
import type { Page } from '@playwright/test'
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

async function stubPreview(
  page: Page,
  joinCreditsExpiry?: { kind: 'never' },
  pending?: Promise<void>
) {
  await page.route('**/api/beta/invite-previews/**', async (route) => {
    await pending
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        state: 'claimable',
        programName: 'Spring beta',
        credits: 1200,
        joinCreditsExpiry,
      }),
    })
  })
}

test('a signed-out visitor sees amount-only credits when expiry is unspecified', async ({
  page,
}) => {
  await stubPreview(page)
  await page.goto(RETURN_PATH)
  await expect(
    page.getByText('1,200 credits that pay for the AI features', {
      exact: true,
    })
  ).toBeVisible()
})

test('a signed-out visitor sees the invite and Create account carries the claim return path', async ({
  page,
}) => {
  let signedInRequests = 0
  await page.route('**/api/beta/invites/**', (route) => {
    signedInRequests++
    return route.abort()
  })
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await stubPreview(page, { kind: 'never' }, pending)
  const previewRequest = page.waitForRequest('**/api/beta/invite-previews/**')

  await page.goto(RETURN_PATH)
  await previewRequest
  const main = page.getByRole('main')
  const divider = main.getByRole('separator')
  await expect(main.getByRole('status')).toHaveText('Checking your invitation…')
  await expect(
    main.getByRole('heading', { name: 'What Catglish does' })
  ).toBeVisible()
  await expect(
    main.getByRole('heading', { name: 'What beta members get' })
  ).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'Full beta details' })
  ).toBeVisible()
  await expect(main.locator('[data-slot="card"]')).toHaveCount(0)
  await expect(main.locator('[data-invite-placeholder]')).toHaveCount(2)
  await expect(main.getByText('Spring beta')).toHaveCount(0)
  await expect(divider).toBeVisible()
  const pendingLine = (await divider.boundingBox())!
  release()

  await expect(page.getByText('Spring beta')).toBeVisible()
  await expect(
    page.getByText(
      '1,200 credits that never expire and pay for the AI features'
    )
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Join the beta' })).toHaveCount(
    0
  )
  await expect(main.getByRole('status')).toHaveCount(0)
  await expect(main.locator('[data-invite-placeholder]')).toHaveCount(0)
  const create = main.getByRole('link', { name: 'Create account', exact: true })
  const signIn = main.getByRole('link', { name: 'Sign in', exact: true })
  const intro = main.getByText(
    'Create an account or sign in to join this beta.'
  )
  await expect(divider).toBeVisible()
  await expect(
    main.getByRole('heading', { name: 'What Catglish does' })
  ).toBeVisible()
  await expect(
    main.getByRole('heading', { name: 'What beta members get' })
  ).toBeVisible()
  await expect(create).toBeVisible()
  await expect(signIn).toBeVisible()
  await expect(signIn).toHaveAttribute(
    'href',
    '/sign-in?redirect_url=%2Fjoin%2Fabc'
  )
  await expect(create).toHaveAttribute(
    'href',
    '/sign-up?redirect_url=%2Fjoin%2Fabc'
  )
  const line = (await divider.boundingBox())!
  expect(Math.abs(line.y - pendingLine.y)).toBeLessThanOrEqual(24)
  const details = (await main
    .getByRole('link', { name: 'Full beta details' })
    .boundingBox())!
  const introBox = (await intro.boundingBox())!
  const createBox = (await create.boundingBox())!
  const signInBox = (await signIn.boundingBox())!
  expect(details.y + details.height).toBeLessThan(line.y)
  expect(signInBox.y).toBeGreaterThanOrEqual(createBox.y)
  expect(signInBox.y + signInBox.height).toBeLessThanOrEqual(
    createBox.y + createBox.height
  )
  expect(introBox.y).toBeGreaterThan(line.y)
  expect(introBox.x).toBe(line.x)
  expect(createBox.x).toBe(line.x)
  expect(signInBox.x).toBeGreaterThan(createBox.x + createBox.width)
  expect(createBox.y).toBeGreaterThan(introBox.y + introBox.height)
  expect(createBox.y - introBox.y - introBox.height).toBeLessThanOrEqual(16)
  await create.focus()
  await page.keyboard.press('Tab')
  await expect(signIn).toBeFocused()
  await create.click()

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
