import { test, expect, skipWithoutLogin } from './fixtures'
import { UI_LANGUAGE_CHOICE_COOKIE } from '../src/lib/uiLanguage'

test.describe('Review', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  const words = ['harbor', 'sail', 'beacon', 'anchor']
  const cards = words.map((english, index) => ({
    wordId: `w${index}`,
    english,
    chinese: '',
    pronunciation: '',
    senses: [{ pos: 'noun', gloss: `Definition of ${english}.` }],
  }))

  test.beforeEach(async ({ page, signedIn }) => {
    void signedIn
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          id: 'review-e2e',
          name: 'Test Reader',
          email: 'reader@example.com',
          status: 'active',
          isAdmin: false,
        },
      })
    )
    await page.route('**/api/version', (route) =>
      route.fulfill({ json: { version: 'e2e', commit: '', build_time: '' } })
    )
    await page.route('**/api/me/review/session', (route) =>
      route.fulfill({ json: { cards, ready: cards.length } })
    )
  })

  test('runs a paid session through all four answers', async ({ page }) => {
    const bodies: unknown[] = []
    await page.route('**/api/me/review/answers', (route) => {
      const body = route.request().postDataJSON()
      bodies.push(body)
      return route.fulfill({
        json: { wordId: body.wordId, due: '2027-01-02T00:00:00Z' },
      })
    })

    await page.goto('/review')
    const labels = ['Again', 'Hard', 'Good', 'Easy']
    for (const [index, word] of words.entries()) {
      await expect(page.getByRole('status')).toHaveText(`${index + 1} / 4`)
      await page
        .getByRole('button', { name: `Show definition for ${word}` })
        .click()
      await expect(page.getByText(`Definition of ${word}.`)).toBeVisible()
      await page.getByRole('button', { name: labels[index] }).click()
    }
    await expect(
      page.getByRole('heading', { name: 'Session complete' })
    ).toBeVisible()
    expect(bodies).toEqual(
      labels.map((label, index) => ({
        wordId: `w${index}`,
        rating: label.toLowerCase(),
      }))
    )
  })

  test('uses the saved language on direct load and in-app navigation', async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([
        { name: UI_LANGUAGE_CHOICE_COOKIE, value: 'zh', url: baseURL! },
      ])
    const html = page.locator('html')
    const reviewHeading = page.getByRole('heading', {
      name: '复习',
      exact: true,
    })

    await page.goto('/review')
    await expect(html).toHaveAttribute('lang', 'zh')
    await expect(reviewHeading).toBeVisible()
    await page.getByRole('button', { name: '显示 harbor 的释义' }).click()
    await expect(page.getByText('Definition of harbor.')).toBeVisible()

    const lookup = page.getByRole('link', { name: 'Word Lookup', exact: true })
    await lookup.click()
    await expect(page).toHaveURL('/lookup')
    await expect(html).toHaveAttribute('lang', 'en')
    await page.getByRole('link', { name: 'Review', exact: true }).click()
    await expect(page).toHaveURL('/review')
    await expect(html).toHaveAttribute('lang', 'zh')
    await expect(reviewHeading).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL('/lookup')
    await expect(html).toHaveAttribute('lang', 'en')
  })

  test('separates the keyboard focus ring from the Good button fill', async ({
    page,
  }) => {
    await page.goto('/review')
    await page
      .getByRole('button', { name: 'Show definition for harbor' })
      .press('Enter')
    await expect(
      page.getByRole('button', { name: 'Again', exact: true })
    ).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')

    const good = page.getByRole('button', { name: 'Good', exact: true })
    await expect(good).toBeFocused()
    await expect(good).toHaveCSS(
      'box-shadow',
      /0px 0px 0px 2px, .*0px 0px 0px 5px/
    )
  })
})
