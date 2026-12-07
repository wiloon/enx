import { scaled } from './timeout-scale'
import { readFileSync } from 'fs'
import { loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import { openPopup } from './helpers'
import { expectSharedUserStillSignedIn } from './shared-session-check'

// ADR-015: the popup never signs in itself (OAuth can't finish in a popup that
// closes on blur); it sends the user to the website and picks the session up
// through syncHost.
test.describe('Popup - Clerk sign-in', () => {
  test('shows the website sign-in entry point when signed out', async ({
    page,
    extensionId,
  }) => {
    await openPopup(page, extensionId)

    await expect(
      page.getByRole('heading', { name: 'Sign in to Catglish' })
    ).toBeVisible({ timeout: scaled(15_000) })
    await expect(
      page.getByRole('button', { name: 'Sign in on the website' })
    ).toBeVisible()
    // No credential form in the extension
    await expect(page.locator('input[type="password"]')).toHaveCount(0)
  })
})

test.describe('Popup - version footer', () => {
  test('shows the installed version, signed out too, with build details on hover', async ({
    page,
    extensionId,
  }) => {
    await openPopup(page, extensionId)
    const version = await page.evaluate(
      () => chrome.runtime.getManifest().version
    )

    const footer = page.getByRole('button', { name: `v${version}` })
    await expect(footer).toBeVisible()
    await expect(footer).toHaveAttribute(
      'title',
      new RegExp(
        `^Catglish v${version.replace(/\./g, '\\.')} .*\\nCommit [0-9a-f]{7,}\\nBuilt `
      )
    )
  })
})

// ADR-096 Decision 10: Chrome fills the manifest's name from _locales.
test.describe('Extension name', () => {
  test.use({ uiLanguage: 'en' })

  test('is the English name on an English browser', async ({
    page,
    extensionId,
  }) => {
    const { extName } = JSON.parse(
      readFileSync(
        new URL('../_locales/en/messages.json', import.meta.url),
        'utf8'
      )
    )
    await openPopup(page, extensionId)

    expect(await page.evaluate(() => chrome.runtime.getManifest().name)).toBe(
      `${extName.message} (Dev)`
    )
  })
})

test.describe('Popup - signed in', () => {
  // Skipped at describe level so the signedIn fixture never runs without
  // credentials (a skip inside the test body would run after fixtures).
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('shows the signed-in popup once the website session is synced', async ({
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openPopup(page, extensionId)

    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({
      timeout: scaled(15_000),
    })
    await expect(
      page.getByRole('button', { name: 'Sign in on the website' })
    ).toHaveCount(0)
  })
})

// ADR-076: written feedback goes through the background worker to enx-api.
test.describe('Popup - send feedback', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('sends written feedback from its own page and thanks the user with a toast', async ({
    page,
    extensionId,
    signedIn: _signedIn,
  }) => {
    await openPopup(page, extensionId)
    await page
      .getByRole('button', { name: 'Send feedback' })
      .click({ timeout: scaled(15_000) })

    const text = page.getByRole('textbox', { name: 'Your feedback' })
    const send = page.getByRole('button', { name: 'Send', exact: true })
    await expect(send).toBeDisabled()
    await expect(page.getByRole('textbox', { name: 'Page URL' })).toBeVisible()

    await text.fill('The popover hides the word I clicked.')
    await expect(page.getByText('1,963 characters left')).toBeVisible()
    await send.click()

    const toast = page.getByRole('status').filter({
      hasText: 'Thanks — feedback sent',
    })
    await expect(toast).toBeVisible({ timeout: scaled(15_000) })
    // Back on the main page, which still fits Chrome's 600px popup.
    await expect(text).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Send feedback' })
    ).toBeVisible()
    const height = await page.evaluate(
      () => document.getElementById('root')!.getBoundingClientRect().height
    )
    expect(height).toBeLessThanOrEqual(600)
    await expect(toast).toBeHidden({ timeout: scaled(5_000) })
  })
})

test.describe('Popup - sign out', { tag: '@isolated' }, () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  test('signs out in place, without reloading the popup', async ({
    browser,
    page,
    extensionId,
    uiOrigin,
    signedIn: _signedIn,
  }) => {
    await openPopup(page, extensionId)
    const signOut = page.getByRole('button', { name: 'Sign out' })
    await expect(signOut).toBeVisible({ timeout: scaled(15_000) })

    // A reload would make Clerk start over (reload clerk-js, refetch the
    // environment and client) before the sign-in card could show.
    let navigations = 0
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) navigations++
    })

    await signOut.click()

    await expect(
      page.getByRole('button', { name: 'Sign in on the website' })
    ).toBeVisible({ timeout: scaled(15_000) })
    expect(navigations).toBe(0)

    // This test's own session is gone; the shared user's saved one is not.
    await expectSharedUserStillSignedIn(browser, uiOrigin)
  })
})
