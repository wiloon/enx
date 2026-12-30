import { test, expect, skipWithoutLogin } from './fixtures'
import type { Locator, Page } from '@playwright/test'
import type { MeData } from '@/types'
import type { JoinCreditsExpiry } from '@/types/adminBeta'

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
  joinCreditsExpiry?: JoinCreditsExpiry,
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

test('the invitation switches languages in place and localizes its destinations', async ({
  page,
}) => {
  await stubPreview(page, { kind: 'days', days: 30 })
  await page.goto(RETURN_PATH)
  const header = page.getByRole('banner')
  await expect(header.getByRole('link', { name: /Catglish/ })).toBeVisible()
  await expect(header.getByRole('link')).toHaveCount(1)
  const switchLanguage = header.getByRole('button', { name: '简体中文' })
  await expect(switchLanguage).toBeVisible()
  await expect(header.getByRole('button')).toHaveCount(1)
  const main = page.getByRole('main')
  await expect(
    main.getByText(
      '1,200 credits, valid for 30 days after you join, that pay for the AI features'
    )
  ).toBeVisible()

  const timeOrigin = await page.evaluate(() => performance.timeOrigin)
  for (const {
    language,
    prefix,
    title,
    accountAction,
    details,
    betaTitle,
    learnMore,
    newTabCue,
  } of [
    {
      language: 'en',
      prefix: '',
      title: 'Catglish closed beta',
      accountAction: 'Create account',
      details: 'Full beta details (opens in a new tab)',
      betaTitle: 'Catglish Beta',
      learnMore: 'Learn more about Catglish (opens in a new tab)',
      newTabCue: '(opens in a new tab)',
    },
    {
      language: 'zh',
      prefix: '/zh',
      title: 'Catglish 封闭内测',
      accountAction: '注册账号',
      details: '查看内测详情 （在新标签页打开）',
      betaTitle: 'Catglish 内测',
      learnMore: '了解更多关于 Catglish 的信息 （在新标签页打开）',
      newTabCue: '（在新标签页打开）',
    },
  ]) {
    if (language === 'zh') await switchLanguage.click()
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(page).toHaveURL(RETURN_PATH)
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin)

    for (const [name, href, heading] of [
      [details, `${prefix}/beta`, betaTitle],
      [learnMore, prefix || '/', 'Read English in English'],
    ]) {
      const link = main.getByRole('link', { name, exact: true })
      await expect(link.getByText(newTabCue)).toHaveCSS('width', '1px')
      const [tab] = await Promise.all([
        page.waitForEvent('popup'),
        link.click(),
      ])
      await expect(tab).toHaveURL(href)
      await expect(tab.locator('html')).toHaveAttribute('lang', language)
      await expect(
        tab.getByRole('heading', { name: heading, exact: true })
      ).toBeInViewport()
      if (name === learnMore) {
        expect(await tab.evaluate(() => window.scrollY)).toBe(0)
        const image = tab.locator(
          'main img[src="/landing/translate-sentence-illustration.webp"]'
        )
        await expect(image).toHaveCount(1)
        await image.scrollIntoViewIfNeeded()
        await expect(image).toBeInViewport()
        await expect
          .poll(() =>
            image.evaluate((img: HTMLImageElement) => img.naturalWidth)
          )
          .toBeGreaterThan(0)
        expect(
          await tab.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth
          )
        ).toBe(true)
      }
      await tab.close()
      await expect(page).toHaveURL(RETURN_PATH)
      await expect(
        main.getByRole('link', { name: accountAction })
      ).toHaveAttribute('href', '/sign-up?redirect_url=%2Fjoin%2Fabc')
    }
  }

  await expect(main.getByText('Spring beta')).toBeVisible()
  await expect(
    main.getByText(
      'Catglish 是一款帮助你在网页上阅读英文的 Chrome 扩展。点击单词即可查词，选中句子就能在浏览器侧边栏查看译文。'
    )
  ).toBeVisible()
  await expect(
    main.getByText('1,200 积分，加入后 30 天内有效，可用于 AI 功能')
  ).toBeVisible()
  await expect(main.getByText('抢先体验新功能')).toBeVisible()
  await expect(main.getByRole('link', { name: '登录' })).toHaveAttribute(
    'href',
    '/sign-in?redirect_url=%2Fjoin%2Fabc'
  )
  await expect(header.getByRole('link', { name: /Catglish/ })).toHaveAttribute(
    'href',
    '/zh'
  )
  await header.getByRole('button', { name: 'English' }).click()
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(
    'Catglish closed beta'
  )
  await expect(page).toHaveURL(RETURN_PATH)
})

test('the desktop marketing homepage keeps its full navigation', async ({
  page,
}) => {
  await page.goto('/')
  const header = page.getByRole('banner')
  for (const name of [
    'Features',
    'How it works',
    'Pricing',
    'Help',
    'GitHub',
    'Sign in',
    'Add to Chrome',
  ]) {
    await expect(header.getByRole('link', { name, exact: true })).toBeVisible()
  }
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
  const details = main.getByRole('link', { name: /Full beta details/ })
  await expect(details).toBeVisible()
  await expect(main.locator('[data-invite-placeholder]')).toHaveCount(2)
  await expect(main.getByText('Spring beta')).toHaveCount(0)
  await expectActionLayout(main, main.getByRole('status'))
  release()

  const program = main.getByText('Spring beta')
  const credits = main.getByText(
    '1,200 credits that never expire and pay for the AI features'
  )
  await expect(program).toBeVisible()
  await expect(credits).toBeVisible()
  await expect(main.getByRole('button', { name: 'Join the beta' })).toHaveCount(
    0
  )
  await expect(main.getByRole('status')).toHaveCount(0)
  await expect(main.locator('[data-invite-placeholder]')).toHaveCount(0)
  const create = main.getByRole('link', { name: 'Create account', exact: true })
  const signIn = main.getByRole('link', { name: 'Sign in', exact: true })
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
  await page.evaluate(() => document.fonts.ready)
  const createBox = (await create.boundingBox())!
  const signInBox = (await signIn.boundingBox())!
  const detailsBox = (await details.boundingBox())!
  const learnMore = main.getByRole('link', {
    name: /Learn more about Catglish/,
  })
  const learnMoreBox = (await learnMore.boundingBox())!
  const badgeBox = (await main
    .getByText(/Members get a Beta Tester badge/)
    .boundingBox())!
  const earlyAccess = (await main
    .getByText('New features early')
    .boundingBox())!
  const creditsBox = (await credits.boundingBox())!
  expect(creditsBox.y + creditsBox.height).toBeLessThan(createBox.y)
  expect(earlyAccess.y + earlyAccess.height).toBeLessThan(createBox.y)
  expect(detailsBox.y).toBeGreaterThan(createBox.y + createBox.height)
  expect(learnMoreBox.y).toBeGreaterThan(createBox.y + createBox.height)
  expect(badgeBox.y).toBeGreaterThan(createBox.y + createBox.height)
  expect(signInBox.y).toBeGreaterThanOrEqual(createBox.y)
  expect(signInBox.y + signInBox.height).toBeLessThanOrEqual(
    createBox.y + createBox.height
  )
  expect(signInBox.x).toBeGreaterThan(createBox.x + createBox.width)
  await expect(create).toHaveCSS(
    'background-color',
    /^(?!rgba\(0, 0, 0, 0\)$).+/
  )
  await expect(signIn).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(
    'Catglish closed beta'
  )
  await expect(main.getByText(/Already have an account/)).toBeVisible()
  await expect(details).toHaveAttribute('href', '/beta')
  await expect(details).toHaveAttribute('target', '_blank')
  await expect(learnMore).toHaveAttribute('href', '/')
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
  await expect(
    main.getByText('Credits that pay for the AI features', { exact: true })
  ).toBeVisible()
  await expect(
    main.getByRole('link', { name: /Full beta details/ })
  ).toBeVisible()
  await expect(
    main.getByRole('link', { name: /Create account|Sign in/ })
  ).toHaveCount(0)
  await expectActionLayout(main, alert, retry)
  await stubPreview(page)
  await retry.click()
  await expectActionLayout(
    main,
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
    const programName = `Autumn reading cohort ${'International'.repeat(16)}`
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
            creditsExpireAt: 1801137600,
            membership: {
              id: 'm1',
              programName,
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
    const prompt = main.getByText('Signed in as reader@example.com', {
      exact: true,
    })
    const join = main.getByRole('button', { name: 'Join the beta' })
    await expect(
      main.getByRole('link', { name: /Full beta details/ })
    ).toBeVisible()
    await expectActionLayout(main, prompt, join)
    expect(attempts).toBe(0)
    await join.click()
    const alert = main.getByRole('alert')
    await expect(alert).toHaveText('Something went wrong. Please try again.')
    await expectActionLayout(main, prompt, join, alert)
    await expect(join).toBeEnabled()
    await join.click()
    const card = main.locator('[data-slot="card"]')
    await expect(card).toHaveCount(1)
    const heading = main.getByRole('heading', { level: 1 })
    await expect(heading).toHaveText('You’ve joined the Catglish beta')
    const check = card.locator('svg[aria-hidden="true"]')
    await expect(check).toBeVisible()
    const [checkBox, headingBox] = await Promise.all([
      check.boundingBox(),
      heading.boundingBox(),
    ])
    expect(checkBox!.x + checkBox!.width).toBeLessThan(headingBox!.x)
    const checkCenterY = checkBox!.y + checkBox!.height / 2
    expect(checkCenterY).toBeGreaterThan(headingBox!.y)
    expect(checkCenterY).toBeLessThan(headingBox!.y + headingBox!.height)
    await expect(card.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(main.getByRole('separator')).toHaveCount(0)
    await expect(page).toHaveURL(RETURN_PATH)
    await expect(main.getByText('Spring beta')).toHaveCount(0)
    const program = card.getByText(`Beta program · ${programName}`, {
      exact: true,
    })
    await expect(program).toBeVisible()
    const { lines, fits } = await program.evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const lines = Array.from(range.getClientRects())
      const { left, right } = element.getBoundingClientRect()
      return {
        lines: new Set(lines.map((line) => line.top)).size,
        fits: lines.every((line) => line.left >= left && line.right <= right),
      }
    })
    expect(lines).toBeGreaterThan(1)
    expect(fits).toBe(true)
    await expect(
      card.getByText('800 credits were added to your account.', { exact: true })
    ).toBeVisible()
    await expect(card.getByText('Expires January 28, 2027')).toBeVisible()

    const setup = card.getByRole('link', { name: 'Set up Catglish' })
    const account = card.getByRole('link', { name: 'View account' })
    await expect(card.getByRole('link')).toHaveCount(2)
    await expect(setup).toHaveAttribute('href', '/welcome')
    await expect(account).toHaveAttribute('href', '/account')
    await expect(setup).toHaveCSS(
      'background-color',
      /^(?!rgba\(0, 0, 0, 0\)$).+/
    )
    await expect(account).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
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
    const heading = main.getByRole('heading', { name: 'Catglish closed beta' })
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
