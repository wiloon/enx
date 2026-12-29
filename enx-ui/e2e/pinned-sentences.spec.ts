import { book, pins } from '../src/test/pinnedSentences'
import { createDeferred } from '../src/test/pronunciationTestHelpers'
import { ZH_ORIGIN } from './e2e-projects'
import { expect, skipWithoutLogin, test } from './fixtures'
import { expectNoPageOverflow } from './layout'

const path = '/pinned-sentences'
const endpoint = '/api' + path
const chapter = pins[0].anchor.sourceUrl

test('gates direct entry before requesting pins', async ({ page }) => {
  let pinRequests = 0
  await page.route('**' + endpoint, (route) => {
    pinRequests++
    return route.abort()
  })
  expect((await page.goto(ZH_ORIGIN + path))?.status()).toBe(404)
  await page.goto(path)
  await expect(page).toHaveURL(/\/sign-in/)
  expect(pinRequests).toBe(0)
})

test.describe('signed-in pin library', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test('opens a chapter and removes the selected pin with the session bearer', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          id: 'pin-reader',
          status: 'active',
          name: 'Pin Reader',
          email: 'reader@example.com',
        },
      })
    )
    await page.route('**' + endpoint, (route) =>
      route.fulfill({ json: { pins } })
    )
    await page.route(chapter, (route) => route.fulfill({ body: 'Chapter one' }))
    const allowRemoval = createDeferred<void>()
    await page.route('**' + endpoint + '/' + pins[0].id, async (route) => {
      await allowRemoval.promise
      await route.fulfill({ status: 204 })
    })

    await page.goto(path)
    const chapters = page.getByRole('region', { name: book, exact: true })
    await expect(chapters.getByRole('listitem')).toHaveCount(2)
    await expect(
      page.getByRole('region', { name: pins[2].bookKey })
    ).toBeVisible()
    await expectNoPageOverflow(page)

    await chapters.getByRole('link', { name: pins[0].anchor.sentence }).click()
    await expect(page).toHaveURL(chapter)
    await page.goto(path)

    const row = chapters
      .getByRole('listitem')
      .filter({ hasText: pins[0].anchor.sentence })
    await expect(row).toBeVisible()
    const sessionToken = await page.evaluate(() => {
      const { Clerk } = window as Window & {
        Clerk?: { session?: { getToken(): Promise<string | null> } }
      }
      return Clerk?.session?.getToken()
    })
    const removal = page.waitForRequest(
      (request) =>
        request.method() === 'DELETE' &&
        new URL(request.url()).pathname.startsWith(endpoint + '/')
    )
    try {
      await row.getByRole('button', { name: 'Remove pinned sentence' }).click()
      const request = await removal
      expect(new URL(request.url()).pathname).toBe(endpoint + '/' + pins[0].id)
      expect(
        Boolean(sessionToken) &&
          (await request.headerValue('authorization')) ===
            `Bearer ${sessionToken}`
      ).toBe(true)
      await expect(row).toBeVisible()
    } finally {
      allowRemoval.resolve()
    }
    await expect(row).toHaveCount(0)
    await expect(
      chapters.getByRole('link', { name: pins[1].anchor.sentence })
    ).toBeVisible()
  })
})
