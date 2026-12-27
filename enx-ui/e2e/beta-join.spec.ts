import { test, expect, skipWithoutLogin } from './fixtures'
import type { Locator, Page } from '@playwright/test'
import type { MeData } from '@/types'

// The closed-beta claim page (ADR-102 Decision 6) through the production
// route. Every /api call is stubbed.

const RETURN_PATH = '/join/abc'

const claimableInvite = {
  success: true,
  state: 'claimable',
  programName: 'Spring beta',
  credits: 1200,
}

function jsonBody(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  }
}

// The signed-in shell reads these beside the invite. `current` is read on
// each request so a claim can change the account the header shows.
async function stubAccountChrome(page: Page, current: () => MeData) {
  await page.route('**/api/me', (route) =>
    route.fulfill(jsonBody({ success: true, ...current() }))
  )
  await page.route('**/api/version', (route) =>
    route.fulfill(
      jsonBody({ success: true, version: 'e2e', commit: '', build_time: '' })
    )
  )
  await page.route('**/api/billing/me', (route) =>
    route.fulfill(
      jsonBody({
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
      jsonBody({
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
}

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

async function expectActionLayout(
  main: Locator,
  prompt: Locator,
  action?: Locator,
  preceding = prompt
) {
  const divider = main.getByRole('separator')
  await expect(prompt).toBeVisible()
  await expect(divider).toBeVisible()
  await expect(main.locator('[data-slot="card"]')).toHaveCount(0)
  const line = (await divider.boundingBox())!
  const text = (await prompt.boundingBox())!
  expect(text.x).toBe(line.x)
  expect(text.y - line.y - line.height).toBeGreaterThanOrEqual(0)
  expect(text.y - line.y - line.height).toBeLessThanOrEqual(16)
  if (action) {
    await expect(action).toBeVisible()
    const button = (await action.boundingBox())!
    expect(button.x).toBe(line.x)
    const previous = (await preceding.boundingBox())!
    const gap = button.y - previous.y - previous.height
    expect(gap).toBeGreaterThan(0)
    expect(gap).toBeLessThanOrEqual(16)
  }
  return line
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
  await expect(main.locator('[data-invite-placeholder]')).toHaveCount(2)
  await expect(main.getByText('Spring beta')).toHaveCount(0)
  const pendingLine = await expectActionLayout(main, main.getByRole('status'))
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
  const line = await expectActionLayout(main, intro, create)
  expect(Math.abs(line.y - pendingLine.y)).toBeLessThanOrEqual(24)
  const details = (await main
    .getByRole('link', { name: 'Full beta details' })
    .boundingBox())!
  const createBox = (await create.boundingBox())!
  const signInBox = (await signIn.boundingBox())!
  expect(details.y + details.height).toBeLessThan(line.y)
  expect(signInBox.y).toBeGreaterThanOrEqual(createBox.y)
  expect(signInBox.y + signInBox.height).toBeLessThanOrEqual(
    createBox.y + createBox.height
  )
  expect(signInBox.x).toBeGreaterThan(createBox.x + createBox.width)
  await create.focus()
  await page.keyboard.press('Tab')
  await expect(signIn).toBeFocused()
  await create.click()

  await expect(page).toHaveURL(/\/sign-up/)
  const redirect = new URL(page.url()).searchParams.get('redirect_url')
  expect(redirect).toBe(RETURN_PATH)
  expect(signedInRequests).toBe(0)
})

test('a failed public preview keeps the same action layout when retried', async ({
  page,
}) => {
  await page.route('**/api/beta/invite-previews/**', (route) =>
    route.fulfill({ status: 502, json: { success: false } })
  )
  await page.goto(RETURN_PATH)
  const main = page.getByRole('main')
  const alert = main.getByRole('alert')
  const retry = main.getByRole('button', { name: 'Try again' })
  await expect(alert).toHaveText('Something went wrong. Please try again.')
  await expectActionLayout(main, alert, retry)
  await stubPreview(page)
  await retry.click()
  await expectActionLayout(
    main,
    main.getByText('Create an account or sign in to join this beta.'),
    main.getByRole('link', { name: 'Create account' })
  )
})

test.describe('signed in', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('claims the invite, shows the credits and Set up Catglish reaches /welcome', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    let joined = false
    let attempts = 0
    await stubAccountChrome(page, () => ({
      ...me,
      betaPrograms: joined ? ['Spring beta'] : [],
    }))
    await page.route('**/api/beta/invites/**', (route) => {
      if (route.request().method() === 'POST') {
        attempts++
        if (attempts === 1) {
          return route.fulfill(
            jsonBody({ success: false, message: 'Try again' }, 502)
          )
        }
        joined = true
        return route.fulfill(
          jsonBody({
            success: true,
            creditsGranted: 800,
            membership: {
              id: 'm1',
              programName: 'Autumn cohort',
              creditsGranted: 1,
              startedAt: 0,
            },
          })
        )
      }
      return route.fulfill(jsonBody(claimableInvite))
    })

    await page.goto(RETURN_PATH)
    await expect(page.getByText('Spring beta')).toBeVisible()
    const main = page.getByRole('main')
    const prompt = main.getByText(/^Signed in as /)
    const join = main.getByRole('button', { name: 'Join the beta' })
    await expectActionLayout(main, prompt, join)
    expect(attempts).toBe(0)
    await join.click()
    const alert = main.getByRole('alert')
    await expect(alert).toHaveText('Something went wrong. Please try again.')
    await expectActionLayout(main, prompt, join, alert)
    await expect(join).toBeEnabled()
    await join.click()
    await expect(main.getByText("You're in Autumn cohort")).toBeVisible()
    await expect(main.getByText('Spring beta')).toHaveCount(0)
    await expect(
      main.getByText('800 credits were added to your account.')
    ).toBeVisible()

    const setup = main.getByRole('link', { name: 'Set up Catglish' })
    await expectActionLayout(
      main,
      main.getByText("You're in Autumn cohort", { exact: true }),
      setup,
      main.getByText('800 credits were added to your account.')
    )
    await expect(
      main.getByRole('link', { name: 'Go to your account' })
    ).toHaveAttribute('href', '/account')
    expect(attempts).toBe(2)
    await setup.click()
    await expect(page).toHaveURL(/\/welcome$/)
  })

  test('a removed claim keeps the preview name, credits and their place', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await stubAccountChrome(page, () => me)
    await page.route('**/api/beta/invites/**', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill(
          jsonBody(
            {
              success: false,
              code: 'already_claimed',
              membershipEndReason: 'removed',
              message: 'You have already joined this beta.',
            },
            409
          )
        )
      }
      return route.fulfill(jsonBody(claimableInvite))
    })

    await page.goto(RETURN_PATH)
    const main = page.getByRole('main')
    const program = main.getByText('Spring beta', { exact: true })
    const credits = main.getByText(
      '1,200 credits that pay for the AI features',
      { exact: true }
    )
    const heading = main.getByRole('heading', { name: 'What Catglish does' })
    const divider = main.getByRole('separator')
    await expect(program).toBeVisible()
    await expect(credits).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const headingY = (await heading.boundingBox())!.y
    const dividerY = (await divider.boundingBox())!.y

    await main.getByRole('button', { name: 'Join the beta' }).click()

    await expect(main.getByRole('alert')).toHaveText(
      'Your membership in this beta has ended.'
    )
    await expect(
      main.getByRole('link', { name: 'Contact support' })
    ).toBeVisible()
    await expect(
      main.getByRole('button', { name: 'Join the beta' })
    ).toHaveCount(0)
    await expect(program).toBeVisible()
    await expect(credits).toBeVisible()
    expect((await heading.boundingBox())!.y).toBe(headingY)
    expect((await divider.boundingBox())!.y).toBe(dividerY)
  })
})
