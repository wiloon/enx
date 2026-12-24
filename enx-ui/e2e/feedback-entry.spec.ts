import type { Locator, Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { ZH_ORIGIN } from './e2e-projects'

// The "Send feedback" entry in the site footer and at the end of every help
// page (#1804, ADR-076 Decision 10). Each trigger is scoped to its landmark:
// the footer is `contentinfo`, the help-page entry sits inside `<main>`.

const SUPPORT_EMAIL = 'support@catglish.com'

const feedbackDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Send feedback' })

// The entry ignores activation while auth is loading, so retry until it opens.
async function openEntry(
  page: Page,
  trigger: Locator,
  dialog = feedbackDialog(page)
) {
  await expect(async () => {
    await trigger.press('Enter')
    await expect(dialog).toBeVisible({ timeout: 1000 })
  }).toPass()
}

async function expectSignedOutActions(page: Page, signInHref: string) {
  const dialog = feedbackDialog(page)
  await expect(
    dialog.getByRole('link', { name: 'Sign in to send feedback' })
  ).toHaveAttribute('href', signInHref)
  await expect(
    dialog.getByRole('link', { name: SUPPORT_EMAIL })
  ).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
}

test.describe('feedback entry (signed out)', () => {
  for (const [landmark, path, other] of [
    ['contentinfo', '/help', 'main'],
    ['main', '/help/install', 'contentinfo'],
  ] as const) {
    test(`${landmark} entry offers sign-in and email with keyboard containment`, async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const feedbackRequests: string[] = []
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/feedback')
          feedbackRequests.push(request.url())
      })
      await page.goto(path)
      const trigger = page
        .getByRole(landmark)
        .getByRole('button', { name: 'Send feedback' })
      const dialog = feedbackDialog(page)
      await openEntry(page, trigger)
      await expectSignedOutActions(
        page,
        `/sign-in?redirect_url=${encodeURIComponent(path)}`
      )
      const close = dialog.getByRole('button', { name: 'Close' })
      const signIn = dialog.getByRole('link', {
        name: 'Sign in to send feedback',
      })
      const email = dialog.getByRole('link', { name: SUPPORT_EMAIL })
      const copy = dialog.getByRole('button', { name: 'Copy support email' })
      await expect(email).toBeVisible()
      await expect(close).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(copy).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('status')).toHaveText('Copied')
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(SUPPORT_EMAIL)
      await page.keyboard.press('Tab')
      await expect(close).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(signIn).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(email).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(copy).toBeFocused()
      expect(await copy.evaluate((el) => el.matches(':focus-visible'))).toBe(
        true
      )
      await page
        .getByRole(other)
        .getByRole('button', { name: 'Send feedback' })
        .dispatchEvent('click')
      await expect(page.getByRole('dialog')).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await trigger.press('Space')
      await expect(close).toBeFocused()
      await close.click()
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      expect(feedbackRequests).toEqual([])
    })
  }
})

async function selectTheme(page: Page, theme: 'light' | 'dark') {
  const group = page.getByRole('contentinfo').getByRole('radiogroup')
  const choice = group.locator(`input[value="${theme}"]`)
  await group.locator(`label:has(input[value="${theme}"])`).click()
  await expect(choice).toBeChecked()
  await expect(page.locator('html')).toHaveCSS('color-scheme', theme)
}

function resolveColour(page: Page, value: string) {
  return page.evaluate((colour) => {
    const sample = document.body.appendChild(document.createElement('span'))
    sample.style.color = colour
    const resolved = getComputedStyle(sample).color
    sample.remove()
    return resolved
  }, value)
}

async function unclippedGeometry(elements: Locator[]) {
  return Promise.all(
    elements.map(async (element) => {
      await expect(element).toBeInViewport({ ratio: 1 })
      expect(
        await element.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight
        )
      ).toBe(true)
      return (await element.boundingBox())!
    })
  )
}

for (const [landmark, path, title, label, copied] of [
  ['contentinfo', '/en', 'Send feedback', 'Copy support email', 'Copied'],
  ['main', '/help/install', 'Send feedback', 'Copy support email', 'Copied'],
  ['contentinfo', '/', '发送反馈', '复制客服邮箱', '已复制'],
] as const) {
  for (const theme of ['light', 'dark'] as const) {
    for (const scale of [1, 2]) {
      test(`${path} ${landmark} confirms copy inline in ${theme} at ${scale * 100}% text size without layout shift`, async ({
        page,
        context,
      }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await page.emulateMedia({
          colorScheme: theme === 'light' ? 'dark' : 'light',
          reducedMotion: 'reduce',
        })
        await page.goto(ZH_ORIGIN + path)
        await selectTheme(page, theme)
        await page.evaluate(
          async (size) => {
            document.documentElement.style.fontSize = size
            await document.fonts.ready
          },
          `${scale * 100}%`
        )

        const dialog = page.getByRole('dialog', { name: title })
        await openEntry(
          page,
          page.getByRole(landmark).getByRole('button', { name: title }),
          dialog
        )
        const email = dialog.getByRole('link', { name: SUPPORT_EMAIL })
        const copy = dialog.getByRole('button', { name: label })
        const status = dialog.getByRole('status')
        const slot = dialog.locator('span[aria-hidden="true"]').filter({
          hasText: copied,
        })
        await expect(email).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
        await expect(email).toHaveCSS('user-select', 'text')
        for (const text of [slot, status]) {
          await expect(text).toHaveCSS('font-size', `${12 * scale}px`)
          await expect(text).toHaveCSS('line-height', `${16 * scale}px`)
        }
        await expect(status).toHaveCSS(
          'color',
          await resolveColour(page, 'var(--muted-foreground)')
        )

        const controls = [dialog, email, copy]
        await expect(status).toBeEmpty()
        const before = await unclippedGeometry(controls)
        const reserved = await slot.boundingBox()
        await copy.press('Enter')
        await expect(status).toHaveText(copied)
        const [frame, address, button, confirmation] = await unclippedGeometry([
          ...controls,
          status,
        ])
        expect(confirmation).toEqual(reserved)
        expect(confirmation.x - (button.x + button.width)).toBeCloseTo(
          6 * scale,
          0
        )
        expect(confirmation.y + confirmation.height / 2).toBeCloseTo(
          button.y + button.height / 2,
          0
        )
        expect(address.x + address.width).toBeLessThanOrEqual(button.x)
        expect(confirmation.x + confirmation.width).toBeLessThanOrEqual(
          frame.x + frame.width
        )
        expect([frame, address, button]).toEqual(before)
        await expect(status).toBeEmpty()
        expect(await unclippedGeometry(controls)).toEqual(before)
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(SUPPORT_EMAIL)

        const icon = copy.locator('svg')
        const brand = await resolveColour(page, 'var(--brand)')
        const tint = await resolveColour(
          page,
          'color-mix(in oklab, var(--brand) 10%, transparent)'
        )
        await expect(icon).toHaveCSS('color', brand)
        await copy.hover()
        await expect(copy).toHaveCSS('background-color', tint)
        await expect(icon).toHaveCSS('color', brand)
      })
    }
  }
}

test.describe('feedback entry (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('the entry inside <main> on a help page opens the feedback form', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await page.goto('/help/get-started')
    await openEntry(
      page,
      page.getByRole('main').getByRole('button', { name: 'Send feedback' })
    )

    await expect(
      feedbackDialog(page).getByRole('textbox', { name: 'Your feedback' })
    ).toBeVisible()
  })
})
