import type { Locator, Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import type { BillingMeData, StatsOverview, WordData } from '@/types'

// What jsdom cannot see on Home (/app): on a phone neither form scrolls
// sideways, and each form's main controls are on screen. The browser has no
// extension, so the new-user form is the longer, three-step one.

const EMPTY_TOTALS = {
  wordsRead: 0,
  articlesRead: 0,
  wordLookups: 0,
  newWords: 0,
  wordsMastered: 0,
  phraseLookups: 0,
  sentenceTranslations: 0,
  contextLookups: 0,
}

const overview = (vocabTotal: number): StatsOverview => ({
  today: { ...EMPTY_TOTALS, wordsRead: 1237, wordLookups: 14 },
  week: { ...EMPTY_TOTALS, wordsRead: 8400 },
  sparkline: [400, 0, 1200, 900, 0, 300, 1237],
  vocab: { total: vocabTotal, mastered: 0 },
  recent: [],
})

const billing: BillingMeData = {
  subscription: { status: 'active', plan: 'pro', currentPeriodEnd: 1893456000 },
  credits: {
    subscriptionBalance: 1000,
    topupBalance: 240,
    trialBalance: 0,
    trialExpiresAt: null,
  },
}

const homeLookupWord: WordData = {
  Id: 'w-home-scratchpad',
  Key: 'scratchpad',
  English: 'scratchpad',
  Pronunciation: "'skrætʃpæd",
  Chinese: 'n. 便签簿',
  LoadCount: 2,
  Known: false,
  WordType: 0,
}

test.describe('app-home (signed in)', { tag: '@signed-in' }, () => {
  skipWithoutLogin(test)

  test.beforeEach(async ({ signedIn }) => {
    void signedIn
  })

  async function openHome(
    page: Page,
    vocabTotal: number,
    dismissible = false,
    desktop = dismissible
  ) {
    await page.route('**/api/stats/overview**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(overview(vocabTotal)),
      })
    )
    await page.route('**/api/billing/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(billing),
      })
    )
    // Without this the stub answers 404, Home reads onboarding as not completed
    // and redirects a zero-lookup user to /welcome.
    await page.route('**/api/me/preferences', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          onboardingCompleted: { effective: true },
          ...(dismissible && {
            homeOnboardingChecklistDismissed: {
              effective: false,
              editable: true,
              value: null,
            },
          }),
        }),
      })
    )
    await page.setViewportSize(
      desktop ? { width: 1280, height: 800 } : { width: 375, height: 800 }
    )
    await page.goto('/app')
  }

  const noSidewaysScroll = (page: Page) =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth
    )

  async function expectWithinViewport(page: Page, locator: Locator) {
    await expect(locator).toBeVisible()
    await locator.scrollIntoViewIfNeeded()
    const box = (await locator.boundingBox())!
    const { width, height } = page.viewportSize()!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(height)
  }

  test('offers a named keyboard-accessible close control on desktop', async ({
    page,
  }) => {
    await openHome(page, 0, false, true)
    const heading = page.getByText('Try Catglish in 1 minute')
    const steps = page.getByRole('list')
    const start = page.getByRole('link', {
      name: 'Start with a sample article',
    })
    await expect(start).toBeVisible()
    const originalLayout = await Promise.all(
      [heading, steps, start].map((locator) => locator.boundingBox())
    )
    await page.unroute('**/api/me/preferences')
    await openHome(page, 0, true)
    const close = page.getByRole('button', {
      name: 'Dismiss onboarding checklist',
    })
    await expectWithinViewport(page, close)
    await expect(page.getByText('0 of 3')).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(3)
    await start.focus()
    await page.keyboard.press('Shift+Tab')
    await expect(close).toBeFocused()
    await expect
      .poll(() => close.evaluate((el) => el.matches(':focus-visible')))
      .toBe(true)
    await expect
      .poll(() => close.evaluate((el) => getComputedStyle(el).boxShadow))
      .toContain('0px 0px 0px 3px')
    expect(
      await Promise.all(
        [heading, steps, start].map((locator) => locator.boundingBox())
      )
    ).toEqual(originalLayout)
    await expect(
      page.getByRole('link', { name: 'Check setup' })
    ).toHaveAttribute('href', '/welcome')
    await page.route('**/api/me/preferences', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      expect(route.request().postDataJSON()).toEqual({
        homeOnboardingChecklistDismissed: true,
      })
      return route.fulfill({
        json: {
          homeOnboardingChecklistDismissed: {
            value: true,
            editable: true,
            effective: true,
          },
        },
      })
    })
    await page.keyboard.press('Enter')
    await expect(page.getByRole('link', { name: /Today/ })).toBeVisible()
    await expect(close).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Check setup' })).toBeVisible()
  })

  async function stubLookupApi(page: Page, word: WordData) {
    let readCalls = 0
    const recorded: unknown[] = []
    await page.route('**/api/dictionary/entries{,/query}', (route) => {
      readCalls++
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ ...word, Word: word.Key, Status: 'found' }]),
      })
    })
    await page.route('**/api/me/word-lookups', (route) => {
      recorded.push(route.request().postDataJSON())
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ queryCount: word.LoadCount + 1, known: false }),
      })
    })
    return {
      readCalls: () => readCalls,
      recorded,
    }
  }

  test('hands off a returning-user Home lookup once and ignores reload, Back, Forward and blank submits', async ({
    page,
  }) => {
    const api = await stubLookupApi(page, homeLookupWord)

    // New user: header has no lookup input.
    await openHome(page, 0, false, true)
    await expect(page.getByText('Try Catglish in 1 minute')).toBeVisible()
    await expect(page.getByLabel('Look up a word')).toHaveCount(0)

    // Returning user: header shows the lookup input beside the greeting.
    await page.unroute('**/api/stats/overview**')
    await openHome(page, 312, false, true)
    const homeInput = page.getByLabel('Look up a word')
    await expectWithinViewport(page, homeInput)

    // Blank submission stays on Home and sends no lookup request.
    await homeInput.fill('   ')
    await homeInput.press('Enter')
    await expect(page).toHaveURL(/\/app$/)
    expect(api.readCalls()).toBe(0)
    expect(api.recorded).toHaveLength(0)

    // Submitting a word hands off to /lookup and reads + records once.
    await homeInput.fill('scratchpad')
    await homeInput.press('Enter')
    await page.waitForURL('**/lookup?word=scratchpad')
    await expect(page.getByText(homeLookupWord.Chinese)).toBeVisible()
    await expect(page.getByTitle('Looked up 3 times')).toBeVisible()
    expect(api.readCalls()).toBe(1)
    expect(api.recorded).toEqual([{ wordId: homeLookupWord.Id }])

    // Reload prefills without reading or recording again.
    await page.reload()
    const lookupInput = page.getByLabel('Enter English word')
    await expect(lookupInput).toHaveValue('scratchpad')
    await expect(page.getByText(homeLookupWord.Chinese)).toHaveCount(0)
    expect(api.readCalls()).toBe(1)
    expect(api.recorded).toHaveLength(1)

    // Back to Home and Forward to /lookup also send neither request.
    await page.goBack()
    await page.waitForURL(/\/app$/)
    await expect(page.getByLabel('Look up a word')).toBeVisible()
    await page.goForward()
    await page.waitForURL('**/lookup?word=scratchpad')
    await expect(lookupInput).toHaveValue('scratchpad')
    await expect(page.getByText(homeLookupWord.Chinese)).toHaveCount(0)
    expect(api.readCalls()).toBe(1)
    expect(api.recorded).toHaveLength(1)
  })

  test('prefills a direct /lookup?word=... URL without reading or recording until submit', async ({
    page,
  }) => {
    const api = await stubLookupApi(page, homeLookupWord)
    await page.route('**/api/me/preferences', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({}),
      })
    )
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/lookup?word=scratchpad')

    const lookupInput = page.getByLabel('Enter English word')
    await expect(lookupInput).toHaveValue('scratchpad')
    expect(api.readCalls()).toBe(0)
    expect(api.recorded).toHaveLength(0)

    await page.getByRole('button', { name: 'Look Up' }).click()
    await expect(page.getByText(homeLookupWord.Chinese)).toBeVisible()
    await expect(page.getByTitle('Looked up 3 times')).toBeVisible()
    expect(api.readCalls()).toBe(1)
    expect(api.recorded).toEqual([{ wordId: homeLookupWord.Id }])
  })

  test(
    'fits the onboarding card on a phone',
    { tag: '@mobile' },
    async ({ page }) => {
      await openHome(page, 0)

      await expect(page.getByText('0 of 3')).toBeVisible()
      await expectWithinViewport(
        page,
        page.getByRole('link', { name: 'Start with a sample article' })
      )
      expect(await noSidewaysScroll(page)).toBe(true)
    }
  )

  test(
    "fits a returning user's numbers and plan on a phone",
    { tag: '@mobile' },
    async ({ page }) => {
      await openHome(page, 312)

      await expectWithinViewport(
        page,
        page.getByRole('link', { name: /Today/ })
      )
      await expectWithinViewport(
        page,
        page.getByRole('link', { name: /credits/ })
      )
      expect(await noSidewaysScroll(page)).toBe(true)
    }
  )
})
