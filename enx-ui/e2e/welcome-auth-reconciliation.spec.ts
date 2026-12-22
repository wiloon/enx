import {
  test,
  expect,
  skipWithoutLogin,
  signInOnce,
  hasClerkUser,
} from './fixtures'
import { stubReturningUser, stubUnpinnedExtension } from './welcome-fixtures'

test.describe('Welcome auth reconciliation', () => {
  skipWithoutLogin(test)
  for (const missed of [false, true]) {
    test(`retains the article after ${missed ? 'refocus' : 'a cross-tab hint'}`, async ({
      page,
      context,
      clerkTesting,
    }) => {
      await clerkTesting()
      await stubUnpinnedExtension(page, true)
      await stubReturningUser(page)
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
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-enx-learning', 'on')
        document.documentElement.setAttribute('data-enx-looked-up', '1')
      })
      await expect(
        page.getByText('Create your free account').locator('../..')
      ).toHaveAttribute('aria-current', 'step')
      const second = await context.newPage()
      await second.goto('/sign-in?src=extension')
      await signInOnce(second, 'isolated')
      expect(await hasClerkUser(second)).toBe(true)
      await second.goto('/extension/connected')
      if (missed) {
        await page.bringToFront()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      }
      await expect(
        page.getByRole('heading', { name: "You're all set" })
      ).toBeVisible()
      await expect(article).toHaveAttribute('data-test-continuity', 'original')
      await expect(page).toHaveURL(/\/welcome\?src=install$/)
      await expect(
        page.getByRole('link', { name: 'Go to your dashboard' })
      ).toHaveAttribute('href', '/app')
    })
  }
})
