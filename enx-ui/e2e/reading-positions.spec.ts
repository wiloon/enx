import { createDeferred } from '../src/test/pronunciationTestHelpers'
import { ZH_ORIGIN } from './e2e-projects'
import { expect, skipWithoutLogin, test } from './fixtures'
import { expectNoPageOverflow, renderedLines } from './layout'

const path = '/reading-positions'
const endpoint = '**/api/reading-positions'

test('enabled reading positions redirects signed-out visitors without listing', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (request) =>
    requests.push(new URL(request.url()).pathname)
  )
  await page.goto(path)
  await expect(page).toHaveURL(/\/sign-in/)
  expect(requests).not.toContain('/api/reading-positions')
})

test('disabled reading positions returns 404 without listing', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (request) =>
    requests.push(new URL(request.url()).pathname)
  )
  const response = await page.goto(ZH_ORIGIN + path)
  expect(response?.status()).toBe(404)
  expect(requests).not.toContain('/api/reading-positions')
})

test.describe('reading positions desktop', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          id: 'position-reader',
          name: 'Position Reader',
          email: 'reader@example.com',
          status: 'active',
        },
      })
    )
    await page.route('**/api/version', (route) =>
      route.fulfill({ json: { version: 'e2e' } })
    )
  })

  test('keeps the list in a single aligned panel from loading through result and failures', async ({
    page,
    signedIn,
  }) => {
    void signedIn
    const sourceUrl = `https://books.example/chapters/${'long'.repeat(50)}`
    const positions = [
      {
        bookKey: 'https://books.example/book-one',
        anchor: { sentence: 'Lights came on.', sourceUrl },
      },
      {
        bookKey: 'https://books.example/book-two',
        anchor: {
          sentence: 'The train pulled in.',
          sourceUrl: 'https://books.example/chapters/two',
        },
      },
    ]
    const answer = createDeferred<void>()
    await page.route(endpoint, async (route) => {
      await answer.promise
      await route.fulfill({ json: { positions } })
    })

    await page.goto(path)
    const heading = page.getByRole('heading', { name: 'Reading Positions' })
    await expect(heading).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Reading Positions' })
    ).toHaveAttribute('aria-current', 'page')
    const panel = page.getByRole('main').locator('[data-slot="card"]')
    await expect(panel.getByRole('status')).toHaveText(
      'Loading reading positions…'
    )
    const loadingBox = (await panel.boundingBox())!
    answer.resolve()

    await expect(panel.getByRole('listitem')).toHaveCount(2)
    await expect(panel.getByRole('listitem').first()).toContainText(
      'Lights came on.'
    )
    const source = panel.getByText(sourceUrl)
    await expect(source).toBeVisible()
    expect(await source.evaluate(renderedLines, false)).toBeGreaterThan(1)
    expect(await panel.boundingBox()).toMatchObject({
      x: loadingBox.x,
      width: loadingBox.width,
    })
    await expectNoPageOverflow(page)

    for (const state of [
      {
        status: 200,
        json: { positions: [] },
        text: 'No reading positions yet.',
      },
      {
        status: 503,
        json: { code: 'feature_disabled' },
        text: 'Reading positions are unavailable on this deployment.',
      },
      {
        status: 500,
        json: { code: 'reading_positions_unavailable' },
        text: 'Could not load reading positions.',
      },
    ]) {
      await page.route(
        endpoint,
        (route) => route.fulfill({ status: state.status, json: state.json }),
        { times: 1 }
      )
      await page.reload()
      await expect(panel.getByText(state.text)).toBeVisible()
      expect(await panel.boundingBox()).toMatchObject({
        x: loadingBox.x,
        width: loadingBox.width,
      })
    }
  })
})
