import { scaled } from './timeout-scale'
import { test, expect, type Page } from '@playwright/test'

test.describe('marketing landing', () => {
  test('/ is the public landing page, not the login form', async ({ page }) => {
    await page.goto('/')
    await expect(
      page.getByRole('heading', {
        name: 'Read English in English',
      })
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: /add to chrome/i }).first()
    ).toBeVisible()
    // No inline sign-in widget on the landing page.
    await expect(page.locator('.cl-signIn-root')).toHaveCount(0)
  })

  test('the feature walkthrough explains reading on the original page', async ({
    page,
  }) => {
    await page.goto('/')
    await expect(
      page.getByRole('heading', { name: 'Learn English as you read' })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', {
        name: 'Translate sentences and short passages in the side panel',
      })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'How Catglish is different' })
    ).toHaveCount(0)
  })
})

test.describe('Clerk sign in (ADR-015)', () => {
  test('/app redirects a signed-out visitor to /sign-in', async ({ page }) => {
    await page.goto('/app')
    await page.waitForURL(/\/sign-in(\/|\?|$)/, { timeout: scaled(15000) })
    expect(new URL(page.url()).pathname).toMatch(/^\/sign-in/)
  })

  test('/sign-in renders the Clerk sign-in widget', async ({ page }) => {
    await page.goto('/sign-in')
    await expect(
      page.locator('.cl-signIn-root, .cl-rootBox').first()
    ).toBeVisible({
      timeout: scaled(15000),
    })
  })

  // The exact regression from the first Clerk deploy: Clerk derives its OAuth
  // callback as `<sign-in path>/sso-callback`. That route must resolve (Clerk's
  // catch-all handles it) — a 404 here means an OAuth login dead-ends after the
  // provider redirects back. See src/__tests__/clerk-routing.test.ts.
  test('/sign-in/sso-callback resolves (no 404)', async ({ page }) => {
    const res = await page.goto('/sign-in/sso-callback')
    expect(res?.ok()).toBe(true)
  })

  test('/sign-up/verify-email-address resolves (no 404)', async ({ page }) => {
    const res = await page.goto('/sign-up/verify-email-address')
    expect(res?.ok()).toBe(true)
  })

  test('/app/sso-callback is NOT a route (nothing should mount SignIn there)', async ({
    page,
  }) => {
    const res = await page.goto('/app/sso-callback')
    expect(res?.status()).toBe(404)
  })
})

// ADR-096 Decision 7, ADR-106: the auth routes follow the UI language choice
// (cookie), then the deployment default, whatever the URL.
const CHOICE = 'catglish_ui_language'

async function setChoice(page: Page, value: 'en' | 'zh') {
  // The page has already been opened, so its origin is the app's.
  await page
    .context()
    .addCookies([{ name: CHOICE, value, url: new URL(page.url()).origin }])
}

async function choiceOf(page: Page) {
  const cookies = await page.context().cookies()
  return cookies.find((c) => c.name === CHOICE)?.value
}

// Clerk renders its copy client-side, so wait for the widget, not the HTML.
const FORM = '.cl-signIn-root, .cl-signUp-root'
const COPY = {
  en: /Continue|Sign in|Sign up/,
  zh: /继续|登录|注册/,
}

test.describe('sign-in and sign-up follow the UI language choice', () => {
  for (const route of ['/sign-in', '/sign-up']) {
    for (const language of ['en', 'zh'] as const) {
      test(`${route} with choice ${language} renders ${language} copy and <html lang>`, async ({
        page,
      }) => {
        await page.goto('/privacy')
        await setChoice(page, language)
        await page.goto(route)
        await expect(page.locator(FORM).first()).toBeVisible({
          timeout: scaled(15000),
        })
        await expect(page.locator('html')).toHaveAttribute('lang', language)
        await expect(page.locator(FORM).first()).toContainText(COPY[language])
        // A reload of the same URL keeps the language.
        await page.reload()
        await expect(page.locator('html')).toHaveAttribute('lang', language)
        await expect(page.locator(FORM).first()).toContainText(COPY[language])
      })
    }
  }

  test('a Clerk step reloads in the chosen language', async ({ page }) => {
    await page.goto('/privacy')
    await setChoice(page, 'zh')
    await page.goto('/sign-up/verify-email-address')
    // With no sign-up in progress Clerk renders no copy at this step, so
    // assert the language and the mounted widget, not its text.
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator(FORM).first()).toBeAttached({
      timeout: scaled(15000),
    })
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator(FORM).first()).toBeAttached({
      timeout: scaled(15000),
    })
    expect(new URL(page.url()).pathname).toBe('/sign-up/verify-email-address')
  })

  test('visiting an auth route leaves the choice alone', async ({ page }) => {
    await page.goto('/sign-in')
    await expect(page.locator(FORM).first()).toBeVisible({
      timeout: scaled(15000),
    })
    expect(await choiceOf(page)).toBeUndefined()
  })

  test('the header sign-in link on /zh/privacy ends at the Chinese form, keeping the choice and the return destination', async ({
    page,
  }) => {
    await page.goto('/zh/privacy')
    // The visit is recorded after hydration (UiLanguageBar).
    await expect.poll(() => choiceOf(page)).toBe('zh')
    await page
      .getByRole('banner')
      .locator('a[href="/app"]')
      .first()
      .click({ timeout: scaled(15000) })
    await page.waitForURL(/\/sign-in(\/|\?|$)/, { timeout: scaled(15000) })
    const destination = new URL(
      new URL(page.url()).searchParams.get('redirect_url') ?? '',
      page.url()
    )
    expect(destination.origin).toBe(new URL(page.url()).origin)
    expect(destination.pathname).toBe('/app')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator(FORM).first()).toContainText(COPY.zh, {
      timeout: scaled(15000),
    })
    expect(await choiceOf(page)).toBe('zh')
  })

  test('the switch re-renders the form in the other language at the same URL, query kept', async ({
    page,
  }) => {
    await page.goto('/sign-in?redirect_url=%2Freader')
    await expect(page.locator(FORM).first()).toContainText(COPY.en, {
      timeout: scaled(15000),
    })
    await page.getByRole('button', { name: '简体中文' }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect(page.locator(FORM).first()).toContainText(COPY.zh, {
      timeout: scaled(15000),
    })
    expect(await choiceOf(page)).toBe('zh')
    const url = new URL(page.url())
    expect(url.pathname).toBe('/sign-in')
    expect(url.search).toContain('redirect_url=%2Freader')
    await page.getByRole('button', { name: 'English', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator(FORM).first()).toContainText(COPY.en, {
      timeout: scaled(15000),
    })
    expect(await choiceOf(page)).toBe('en')
    const back = new URL(page.url())
    expect(back.pathname).toBe('/sign-in')
    expect(back.search).toContain('redirect_url=%2Freader')
  })
})
