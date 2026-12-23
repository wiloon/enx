import {
  test,
  expect,
  skipWithoutLogin,
  signInOnce,
  hasClerkUser,
} from './fixtures'
import { RECOMMENDED_SITES } from '../src/lib/recommendedSites'
import { stubReturningUser, stubUnpinnedExtension } from './welcome-fixtures'

test.describe('Welcome auth reconciliation', () => {
  skipWithoutLogin(test)
  for (const [missed, completed] of [
    [false, true],
    [true, true],
    [false, false],
  ]) {
    test(`retains the article after ${missed ? 'refocus' : 'a cross-tab hint'} (completed=${completed})`, async ({
      page,
      context,
      clerkTesting,
    }) => {
      await clerkTesting()
      await stubUnpinnedExtension(page, true, true)
      await stubReturningUser(page, completed)
      if (missed) {
        await page.addInitScript(() => {
          const NativeChannel = window.BroadcastChannel
          window.BroadcastChannel = class extends NativeChannel {
            constructor(name: string) {
              super(name === 'enx:auth-change' ? 'missed-auth-change' : name)
            }
          }
        })
      }
      await page.goto('/welcome?src=install')
      await expect(
        page.getByRole('link', { name: 'Create free account' })
      ).toBeVisible()
      const article = page.getByRole('region', { name: 'Sample article' })
      await expect(article).toBeVisible()
      await article.evaluate((el) =>
        el.setAttribute('data-test-continuity', 'original')
      )
      if (completed)
        await page.evaluate(() => {
          document.documentElement.setAttribute('data-enx-learning', 'on')
          document.documentElement.setAttribute('data-enx-looked-up', '1')
        })
      await expect(
        page
          .locator('ol > li[aria-current="step"]')
          .getByRole('link', { name: 'Sign in' })
      ).toBeVisible()
      const second = await context.newPage()
      await second.goto('/sign-in?src=extension')
      await signInOnce(second, 'isolated')
      expect(await hasClerkUser(second)).toBe(true)
      await second.goto('/extension/connected')
      if (missed) {
        await page.bringToFront()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      }
      if (completed) {
        await expect(
          page.getByRole('heading', { name: "You're all set" })
        ).toBeVisible()
      } else {
        await expect(
          page.locator('ol > li[aria-current="step"]')
        ).toContainText('Turn on Catglish')
      }
      await expect(
        page.getByRole('heading', { name: 'Something to read' })
      ).toBeVisible()
      await expect(article).toHaveAttribute('data-test-continuity', 'original')
      await expect(page).toHaveURL(/\/welcome\?src=install$/)
      const dashboard = page.getByRole('link', { name: 'Go to your dashboard' })
      await expect(dashboard).toHaveAttribute('href', '/app')
      if (!completed) {
        await page.evaluate(() => {
          document.documentElement.setAttribute('data-enx-learning', 'on')
        })
        await expect(
          page.locator('ol > li[aria-current="step"]')
        ).toContainText('Click any word in the article')
        for (const site of RECOMMENDED_SITES) {
          const link = page.getByRole('link', {
            name: site.name + ' (opens in a new tab)',
          })
          await expect(link).toHaveAttribute('href', site.url)
          await expect(link).toHaveAttribute('target', '_blank')
        }
        const patch = page.waitForRequest(
          (request) =>
            request.url().endsWith('/api/me/preferences') &&
            request.method() === 'PATCH'
        )
        await dashboard.click()
        expect((await patch).postDataJSON()).toMatchObject({
          onboardingCompleted: true,
          onboardingOutcome: 'skipped',
        })
        await expect(
          page.getByRole('heading', { name: 'Try Catglish in 1 minute' })
        ).toBeVisible()
        await expect(page).toHaveURL(/\/app$/)
      }
    })
  }
})
