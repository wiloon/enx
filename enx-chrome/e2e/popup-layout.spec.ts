import type { PopupSummary } from '../src/lib/popupSummary'
import { setPreference } from './theme-preference'
import { scaled } from './timeout-scale'
import type { BrowserContext, Locator, Page } from '@playwright/test'
import { FIXTURE_ORIGIN, loginAvailable, LOGIN_SKIP_REASON } from './auth'
import { expect, test } from './fixtures'
import {
  enableLearningMode,
  mockBackendFetch,
  openPopup,
  sendArticleAction as pageAction,
} from './helpers'

// Chrome caps an action popup at 600px tall and scrolls anything beyond it.
const POPUP_MAX_HEIGHT = 600

const POPUP_SUMMARY_WITH_NOTICE = {
  stats: {
    wordsReadThisWeek: 1237,
    vocabTotal: 42,
    vocabMastered: 7,
  },
  billing: {
    subscriptionBalance: 0,
    topupBalance: 8,
    trialBalance: 0,
    trialExpiresAt: null,
    subscriptionStatus: 'active',
    lowBalanceThreshold: 20,
  },
}

// The sign-in fixture opens a popup before layout setup, so give the popup under
// test its own policy reply and hold its summary until releasePopupSummary runs.
async function holdPopupSummary(popup: Page, statsEnabled: boolean) {
  await popup.addInitScript(enabled => {
    type Hold = {
      promise: Promise<unknown>
      resolve: (value: unknown) => void
    }
    const hold: Hold = {
      promise: null as unknown as Promise<unknown>,
      resolve: () => {},
    }
    hold.promise = new Promise(resolve => {
      hold.resolve = resolve
    })
    ;(
      globalThis as unknown as { __enxPopupSummaryHold: Hold }
    ).__enxPopupSummaryHold = hold
    const original = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = ((message: unknown, ...rest: unknown[]) => {
      const type = (message as { type?: string } | null)?.type
      if (type === 'refreshPopupPolicy') {
        return Promise.resolve(enabled ? Date.now() + 60000 : 0)
      }
      if (type === 'GET_POPUP_SUMMARY') return hold.promise
      return (original as (...args: unknown[]) => unknown)(message, ...rest)
    }) as typeof chrome.runtime.sendMessage
  }, statsEnabled)
}

async function releasePopupSummary(popup: Page, summary: PopupSummary) {
  await popup.evaluate(value => {
    const hold = (
      globalThis as unknown as {
        __enxPopupSummaryHold: { resolve: (v: unknown) => void }
      }
    ).__enxPopupSummaryHold
    hold.resolve(value)
  }, summary)
}

// The tallest article row: a choice that holds for this page only, whose
// explanation and Use automatic show under the row. A hashed class name is
// what keeps the choice from being remembered.
async function choosePageOnlyArticle(context: BrowserContext, page: Page) {
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div class="css-a1b2c3">A sailor reads this article.</div><div>A fox reads another story.</div>'
  })
  expect(await pageAction(context, page, 'chooseArticle')).toMatchObject({
    success: true,
  })
  await page
    .locator('body > div:first-child')
    .hover({ position: { x: 8, y: 8 } })
  await page.mouse.down()
  await page.mouse.up()
  await expect
    .poll(() => pageAction(context, page, 'getArticleChoice'))
    .toMatchObject({ choice: { source: 'your-choice', saved: false } })
}

async function showAsOrdinarySite(popup: Page) {
  // localhost is a required host permission, so the popup would leave out
  // "Always enable on this site" (adr-039). Show the popup the tab as an
  // ordinary site instead; the tab id, and so the page itself, stay real.
  await popup.addInitScript(fixtureOrigin => {
    const query = chrome.tabs.query.bind(chrome.tabs)
    chrome.tabs.query = (async (info: chrome.tabs.QueryInfo) =>
      (await query(info)).map(tab =>
        tab.url?.startsWith(fixtureOrigin)
          ? {
              ...tab,
              url: tab.url.replace(fixtureOrigin, 'https://example.org'),
            }
          : tab
      )) as typeof chrome.tabs.query
  }, FIXTURE_ORIGIN)
}

test.describe('Popup - layout', () => {
  test.skip(!loginAvailable, LOGIN_SKIP_REASON)

  for (const scenario of [
    'automatic',
    'page-only choice',
    'statistics disabled',
  ] as const) {
    test(`on an article page (${scenario}), the main page fits without a scrollbar`, async ({
      context,
      page,
      extensionId,
      signedIn: _signedIn,
    }, testInfo) => {
      const statsEnabled = scenario !== 'statistics disabled'
      await mockBackendFetch(context)
      await page.goto(
        '/article-pick.html?article=' + 'long-address-'.repeat(12)
      )
      if (scenario === 'page-only choice') {
        await choosePageOnlyArticle(context, page)
      }
      const popup = await context.newPage()
      await showAsOrdinarySite(popup)
      await popup.addInitScript(() => {
        chrome.commands.getAll = (async () => [
          { name: 'toggle-learning-mode', shortcut: '' },
        ]) as typeof chrome.commands.getAll
        const send = chrome.runtime.sendMessage.bind(chrome.runtime)
        chrome.runtime.sendMessage = ((
          message: { type: string; savedPage?: { url: string } },
          ...args: unknown[]
        ) => {
          if (message.type === 'savePage') {
            return Promise.resolve({
              success: true,
              data: { page: { id: 'fixture', url: message.savedPage!.url } },
            })
          }
          if (message.type === 'removeSavedPage')
            return Promise.resolve({ success: true })
          return (send as (...args: unknown[]) => unknown)(message, ...args)
        }) as typeof chrome.runtime.sendMessage
      })
      await holdPopupSummary(popup, statsEnabled)
      await popup.setViewportSize({ width: 340, height: POPUP_MAX_HEIGHT })
      await page.bringToFront()
      await popup.goto(`chrome-extension://${extensionId}/popup.html`)

      // Every card a signed-in user can see on an ordinary article page.
      await expect(
        popup.getByRole('button', { name: 'Choose article' })
      ).toBeVisible({ timeout: scaled(15_000) })
      const statsCard = popup.getByTestId('popup-stats-card')
      if (statsEnabled) {
        await expect(statsCard).toBeVisible()
        await releasePopupSummary(popup, POPUP_SUMMARY_WITH_NOTICE)
        await expect(popup.getByText('1,200')).toBeVisible()
        await expect(popup.getByTestId('popup-stats-credit-notice')).toBeVisible()
      } else {
        await expect(statsCard).toHaveCount(0)
        await expect(
          popup.getByTestId('popup-stats-credit-notice')
        ).toHaveCount(0)
        const spacing = await popup
          .getByRole('button', { name: 'Sign out' })
          .evaluate(button => {
            const account = button.parentElement!
            const body = account.parentElement!
            const bounds = account.getBoundingClientRect()
            return {
              top: bounds.top - body.getBoundingClientRect().top,
              next:
                account.nextElementSibling!.getBoundingClientRect().top -
                bounds.bottom,
            }
          })
        expect(spacing).toEqual({ top: 0, next: 8 })
      }
      if (scenario === 'page-only choice') {
        await expect(
          popup.getByRole('button', { name: 'Use automatic' })
        ).toBeVisible()
        await expect(popup.getByText(/cannot be remembered/)).toBeVisible()
      }
      await expect(
        popup.getByTestId('popup-auto-enable-site-toggle')
      ).toBeAttached()
      await expect(
        popup.getByTestId('popup-word-highlight-toggle')
      ).toBeAttached()
      await expect(popup.getByTestId('popup-open-sentence-panel')).toBeVisible()
      await expect(popup.getByTestId('save-link-card')).toBeVisible()
      await expect(
        popup.getByRole('button', { name: 'Send feedback' })
      ).toBeVisible()

      await expect(
        popup.getByTestId('learning-mode-set-shortcut')
      ).toBeVisible()
      const url = popup.getByTestId('save-link-url')
      const assertUrl = async () => {
        expect(
          await url.evaluate(element => {
            const style = getComputedStyle(element)
            return {
              sameFont:
                style.fontFamily ===
                getComputedStyle(element.parentElement!).fontFamily,
              ellipsis: style.textOverflow,
              singleLine: style.whiteSpace,
              truncated: element.scrollWidth > element.clientWidth,
              fullTitle: element.getAttribute('title') === element.textContent,
            }
          })
        ).toEqual({
          sameFont: true,
          ellipsis: 'ellipsis',
          singleLine: 'nowrap',
          truncated: true,
          fullTitle: true,
        })
      }
      await assertUrl()
      if (scenario !== 'automatic') {
        await popup.getByTestId('save-link-save').click()
        await expect(popup.getByText('Link saved')).toBeVisible()
        await assertUrl()
      }

      const version = popup.getByRole('button', { name: /^v\d/ })
      await expect(version).toHaveCount(1)
      const geometry = await popup.evaluate(() => {
        const feedback = [...document.querySelectorAll('button')].find(
          button => button.textContent?.trim() === 'Send feedback'
        )!
        const version = [...document.querySelectorAll('button')].find(button =>
          /^v\d/.test(button.textContent ?? '')
        )!
        const versionText = document.createRange()
        versionText.selectNodeContents(version)
        const versionRect = versionText.getBoundingClientRect()
        const feedbackText = document.createRange()
        feedbackText.selectNode(feedback.lastChild!)
        const feedbackRect = feedbackText.getBoundingClientRect()
        const card = document
          .querySelector('[data-testid="save-link-card"]')!
          .getBoundingClientRect()
        const row = feedback.parentElement!.getBoundingClientRect()
        const root = document.getElementById('root')!.getBoundingClientRect()
        const lineLeft = feedback.getBoundingClientRect().left
        const lineRight = version.getBoundingClientRect().right
        return {
          lineCentreDifference: Math.abs(
            (lineLeft + lineRight) / 2 - (root.left + root.width / 2)
          ),
          feedbackIsLeft: feedbackRect.right < versionRect.left,
          hasIcon: feedback.querySelector('svg') !== null,
          centreDifference: Math.abs(
            feedbackRect.y +
              feedbackRect.height / 2 -
              versionRect.y -
              versionRect.height / 2
          ),
          cardGap: row.top - card.bottom,
          bottomGap: root.bottom - row.bottom,
          scrollHeight: document.documentElement.scrollHeight,
          scrollWidth: document.documentElement.scrollWidth,
        }
      })
      expect(geometry.centreDifference).toBeLessThanOrEqual(1)
      expect(geometry.lineCentreDifference).toBeLessThanOrEqual(2)
      expect(geometry.feedbackIsLeft).toBe(true)
      expect(geometry.hasIcon).toBe(false)
      expect(geometry.cardGap).toBeGreaterThanOrEqual(3)
      expect(geometry.cardGap).toBeLessThanOrEqual(5)
      expect(geometry.bottomGap).toBeGreaterThanOrEqual(7)
      expect(geometry.bottomGap).toBeLessThanOrEqual(12)
      expect(geometry.scrollHeight).toBeLessThanOrEqual(POPUP_MAX_HEIGHT)
      expect(geometry.scrollWidth).toBeLessThanOrEqual(340)

      const height = await popup.evaluate(
        () => document.getElementById('root')!.getBoundingClientRect().height
      )
      const screenshotPath = `test-results/popup-layout-${scenario.replace(/\W+/g, '-')}.png`
      await popup.screenshot({ path: screenshotPath })
      await testInfo.attach(`popup-${scenario}`, {
        path: screenshotPath,
        contentType: 'image/png',
      })
      expect(height).toBeLessThanOrEqual(POPUP_MAX_HEIGHT)
      await popup.locator('html').evaluate(element => {
        element.style.fontSize = '32px'
      })
      expect(
        await popup
          .locator('html')
          .evaluate(element => element.scrollWidth <= element.clientWidth)
      ).toBe(true)
      for (const [card, action, titleText] of [
        [
          popup.getByRole('region', { name: 'Article area' }),
          popup.getByRole('button', { name: 'Choose article' }),
          'Article',
        ],
        [
          popup.getByTestId('save-link-card'),
          popup.getByRole('button', {
            name: scenario === 'automatic' ? 'Save' : 'Remove',
            exact: true,
          }),
          scenario === 'automatic' ? 'Save this link' : 'Link saved',
        ],
      ] as const) {
        const bounds = (await card.boundingBox())!
        const button = (await action.boundingBox())!
        expect(button.x).toBeGreaterThanOrEqual(bounds.x)
        expect(button.x + button.width).toBeLessThanOrEqual(
          bounds.x + bounds.width
        )
        expect(button.y + button.height).toBeLessThanOrEqual(
          bounds.y + bounds.height
        )
        const title = (await card
          .getByText(titleText, { exact: true })
          .boundingBox())!
        expect(
          title.x + title.width <= button.x ||
            title.y + title.height <= button.y
        ).toBe(true)
      }
      await version.scrollIntoViewIfNeeded()
      await expect(version).toBeInViewport()
      await popup.screenshot({
        path: testInfo.outputPath('popup-200.png'),
        fullPage: true,
      })
      await popup.locator('html').evaluate(element => {
        element.style.fontSize = ''
      })
      await version.hover()
      await expect(version).toHaveAttribute(
        'title',
        /Catglish v[\s\S]*Click to copy/
      )
      await version.click()
      await expect(
        popup.getByRole('button', { name: 'Copied', exact: true })
      ).toBeVisible()
      await popup.getByRole('button', { name: 'Send feedback' }).click()
      await expect(
        popup.getByRole('textbox', { name: 'Your feedback' })
      ).toBeVisible()
      await expect(
        popup.getByRole('button', { name: /^v\d|^Copied$/ })
      ).toHaveCount(0)
    })
  }

  const adequateBilling = {
    ...POPUP_SUMMARY_WITH_NOTICE.billing,
    topupBalance: 100,
  }
  const summaries: [string, PopupSummary][] = [
    ['notice', POPUP_SUMMARY_WITH_NOTICE],
    [
      'adequate credits',
      { ...POPUP_SUMMARY_WITH_NOTICE, billing: adequateBilling },
    ],
    ['stats failed with notice', { ...POPUP_SUMMARY_WITH_NOTICE, stats: null }],
    ['stats failed without notice', { stats: null, billing: adequateBilling }],
    ['billing failed', { ...POPUP_SUMMARY_WITH_NOTICE, billing: null }],
    ['both failed', { stats: null, billing: null }],
  ]
  const summaryCases = summaries.flatMap(([name, summary]) =>
    [16, 32].map(size => ({ name, summary, size }))
  )
  for (const { name, summary, size } of summaryCases) {
    test(`stats card shows placeholders until GET_POPUP_SUMMARY arrives, without shifting learning mode (${name}, ${size}px)`, async ({
      context,
      page,
      extensionId,
      signedIn: _signedIn,
    }, testInfo) => {
      await mockBackendFetch(context)
      await page.goto('/article-pick.html')
      const popup = await context.newPage()
      await showAsOrdinarySite(popup)
      await holdPopupSummary(popup, true)
      await popup.setViewportSize({ width: 340, height: POPUP_MAX_HEIGHT })
      await page.bringToFront()
      await popup.goto(`chrome-extension://${extensionId}/popup.html`)

      await expect(popup.getByTestId('popup-stats-card')).toBeVisible({
        timeout: scaled(15_000),
      })
      await expect(
        popup.getByTestId('popup-stats-card').getByText('—')
      ).toHaveCount(2)
      await expect(popup.getByTestId('popup-stats-credit-notice')).toHaveCount(
        0
      )

      await setPreference(context, size === 16 ? 'light' : 'dark')
      if (size === 32) {
        await expect(popup.locator('html')).toHaveClass(/\bdark\b/)
      } else {
        await expect(popup.locator('html')).not.toHaveClass(/\bdark\b/)
      }
      await popup.locator('html').evaluate((element, fontSize) => {
        element.style.fontSize = `${fontSize}px`
      }, size)
      const statsCard = popup.getByTestId('popup-stats-card')
      const measureFigures = () =>
        statsCard.getByRole('link').evaluateAll(links =>
          links.slice(0, 2).map(link => {
            const [figure, label] = Array.from(link.children).map(child =>
              child.getBoundingClientRect()
            )
            const card = link
              .closest('[data-testid="popup-stats-card"]')!
              .getBoundingClientRect()
            return {
              top: figure.top - card.top,
              bottom: card.bottom - label.bottom,
              gap: label.top - figure.bottom,
              figureTop: figure.top,
            }
          })
        )
      await popup.screenshot({
        path: testInfo.outputPath('placeholder.png'),
        fullPage: true,
      })
      const assertFigures = async (hasNotice: boolean) => {
        const figures = await measureFigures()
        for (const figure of figures) {
          if (size === 16 && !hasNotice) {
            expect(figure.top).toBeGreaterThanOrEqual(12)
            expect(figure.top).toBeLessThanOrEqual(14)
            expect(figure.bottom).toBeCloseTo(figure.top, 0)
          }
          expect(figure.gap).toBe(size / 4)
        }
        expect(figures[0].figureTop).toBe(figures[1].figureTop)
      }
      await assertFigures(false)

      const measure = () =>
        popup.evaluate(() => {
          const card = document
            .querySelector('[data-testid="popup-stats-card"]')!
            .getBoundingClientRect()
          const learning =
            document.querySelector('[data-testid="learning-mode-enable"]') ||
            document.querySelector('[data-testid="learning-mode-card"]')
          return {
            cardHeight: card.height,
            learningTop: learning!.getBoundingClientRect().top,
          }
        })

      const before = await measure()
      await releasePopupSummary(popup, summary)
      if (summary.stats) {
        await expect(statsCard.getByText('1,200')).toBeVisible()
        await expect(statsCard.getByText('42')).toBeVisible()
      } else {
        await expect(statsCard.getByText('—')).toHaveCount(2)
      }
      const notice = popup.getByTestId('popup-stats-credit-notice')
      if (summary.billing?.topupBalance === 8) {
        await expect(notice).toHaveText('Only 8 AI credits left · Get more')
        expect(
          await notice.evaluate(
            element => element.scrollWidth <= element.clientWidth
          )
        ).toBe(true)
      } else {
        await expect(notice).toHaveCount(0)
      }
      await assertFigures(summary.billing?.topupBalance === 8)
      expect(
        await statsCard.evaluate(card => {
          const bounds = card.getBoundingClientRect()
          return [...card.querySelectorAll('a')].every(link => {
            const rect = link.getBoundingClientRect()
            return (
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom &&
              rect.left >= bounds.left &&
              rect.right <= bounds.right
            )
          })
        })
      ).toBe(true)
      await popup.screenshot({
        path: testInfo.outputPath('summary.png'),
        fullPage: true,
      })

      const after = await measure()
      expect(after.cardHeight).toBe(before.cardHeight)
      expect(after.learningTop).toBe(before.learningTop)
    })
  }
})

const handoffCopy = 'After signing in, reopen this popup.'

const signedOutScenarios = (['light', 'dark'] as const).flatMap(theme =>
  (['anonymous off', 'anonymous on', 'returning'] as const).map(state => ({
    theme,
    state,
  }))
)

for (const { theme, state } of signedOutScenarios) {
  const returning = state === 'returning'
  test(`${state} popup fits at default and enlarged text sizes in ${theme} mode`, async ({
    context,
    page,
    extensionId,
  }, testInfo) => {
    let popup = page
    if (state === 'anonymous on') {
      await page.goto('/test-page.html')
      await enableLearningMode(page, extensionId)
      popup = await context.newPage()
      await page.bringToFront()
    }
    await popup.setViewportSize({ width: 340, height: POPUP_MAX_HEIGHT })
    const opposite = theme === 'light' ? 'dark' : 'light'
    await popup.emulateMedia({ colorScheme: opposite })
    await setPreference(context, theme)
    if (returning) {
      await context
        .serviceWorkers()[0]
        .evaluate(() =>
          chrome.storage.local.set({ 'enx-ever-signed-in': true })
        )
    }
    await openPopup(popup, extensionId)
    const root = popup.locator('html')
    const darkClass = /\bdark\b/
    const expectTheme = async (scheme: typeof theme) => {
      if (scheme === 'dark') {
        await expect(root).toHaveClass(darkClass)
      } else {
        await expect(root).not.toHaveClass(darkClass)
      }
    }

    const name = returning ? 'Sign in to Catglish' : 'Unlock more features'
    const benefitCopy = returning
      ? 'Sign in to continue reading with Catglish.'
      : 'Save words, track progress, and get AI explanations.'
    const heading = popup.getByRole('heading', { name })
    const card = popup.getByRole('region', { name })
    const benefit = popup.getByText(benefitCopy, { exact: true })
    const handoff = popup.getByText(handoffCopy, { exact: true })
    const action = popup.getByRole('button', { name: 'Sign in' })
    await expect(heading).toBeVisible()
    await expect(benefit).toBeVisible()
    await expect(handoff).toBeVisible()
    await expect(action).toBeVisible()
    await expect(popup.getByTestId('catglish-logo')).toHaveCount(1)
    await expect(
      popup.locator('header').getByTestId('catglish-logo')
    ).toBeVisible()
    await expect(card.getByTestId('catglish-logo')).toHaveCount(0)
    const learning = popup.getByTestId(
      state === 'anonymous on' ? 'learning-mode-card' : 'learning-mode-enable'
    )
    if (returning) {
      await expect(learning).toHaveCount(0)
    } else {
      await expect(learning).toBeVisible()
      expect((await learning.boundingBox())!.y).toBeLessThan(
        (await heading.boundingBox())!.y
      )
    }
    await expect(popup.getByTestId('popup-stats-card')).toHaveCount(0)
    await expect(popup.getByRole('button', { name: /^v\d/ })).toBeVisible()
    await expect(
      popup.getByRole('button', { name: 'Send feedback' })
    ).toHaveCount(0)
    await expectTheme(theme)

    const measureCopy = (copy: Locator) =>
      copy.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const bounds = element.getBoundingClientRect()
        const lines = Array.from(range.getClientRects())
        return {
          size: parseFloat(getComputedStyle(element).fontSize),
          lines: lines.length,
          fits: lines.every(
            line =>
              line.left >= bounds.left &&
              line.right <= bounds.right &&
              line.top >= bounds.top &&
              line.bottom <= bounds.bottom
          ),
        }
      })

    const contentWidth = await card.evaluate(element => {
      const style = getComputedStyle(element)
      return (
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight)
      )
    })
    const actionBox = (await action.boundingBox())!
    const benefitBox = (await benefit.boundingBox())!
    const headingBox = (await heading.boundingBox())!
    expect(actionBox.width).toBeCloseTo(contentWidth, 0)
    expect(actionBox.y - benefitBox.y - benefitBox.height).toBeGreaterThan(
      benefitBox.y - headingBox.y - headingBox.height
    )

    const colors = await action.evaluate(element => {
      const probe = document.createElement('span')
      element.appendChild(probe)
      probe.style.color = 'var(--color-brand)'
      const brand = getComputedStyle(probe).color
      probe.style.color = 'var(--color-brand-foreground)'
      const foreground = getComputedStyle(probe).color
      probe.remove()
      return { brand, foreground }
    })
    await expect(action).toHaveCSS(
      'background-color',
      returning ? colors.brand : 'rgba(0, 0, 0, 0)'
    )
    await expect(action).toHaveCSS(
      'color',
      returning ? colors.foreground : colors.brand
    )
    if (!returning) {
      await expect(action).toHaveCSS('border-color', colors.brand)
      await expect(action).toHaveCSS('border-top-width', '1px')
      await expect(heading).toHaveCSS('font-size', '14px')
      await expect(heading).toHaveCSS('font-weight', '600')
      const learningBox = (await learning.boundingBox())!
      expect(headingBox.y - learningBox.y - learningBox.height).toBeCloseTo(
        16,
        0
      )
      expect(benefitBox.y - headingBox.y - headingBox.height).toBeCloseTo(8, 0)
      expect(actionBox.y - benefitBox.y - benefitBox.height).toBeCloseTo(12, 0)
      const lineWidths = await benefit.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return Array.from(range.getClientRects(), rect => rect.width)
      })
      expect(lineWidths).toHaveLength(2)
      expect(Math.min(...lineWidths) / Math.max(...lineWidths)).toBeGreaterThan(
        0.65
      )
      if (state === 'anonymous off') {
        await expect(learning).toHaveCSS('background-color', colors.brand)
        await expect(learning).toHaveCSS('color', colors.foreground)
        await expect(learning).toHaveCSS('border-radius', '12px')
      }
    }

    const defaultBenefit = await measureCopy(benefit)
    const defaultHandoff = await measureCopy(handoff)
    expect(defaultBenefit.size).toBeCloseTo(13)
    expect(defaultBenefit.fits).toBe(true)
    expect(actionBox.height).toBeLessThanOrEqual(34)
    expect(actionBox.y - benefitBox.y - benefitBox.height).toBeLessThanOrEqual(
      12
    )
    expect((await card.boundingBox())!.height).toBeLessThan(180)
    expect(defaultHandoff.size).toBeCloseTo(11)
    expect(defaultHandoff.fits).toBe(true)
    await popup.screenshot({
      path: testInfo.outputPath(`popup-${theme}.png`),
    })

    if (!returning) {
      const height = (await learning.boundingBox())!.height
      expect(height).toBeGreaterThanOrEqual(44)
      expect(height).toBeLessThanOrEqual(46)
      const control =
        state === 'anonymous on'
          ? popup.getByTestId('learning-mode-turn-off')
          : learning
      await control.focus()
      await popup.keyboard.press('Tab')
      await popup.keyboard.press('Shift+Tab')
      await expect(control).toBeFocused()
      const outline = await control.evaluate(element => {
        const style = getComputedStyle(element)
        const brand = document.createElement('span')
        brand.style.color = 'var(--color-brand)'
        element.appendChild(brand)
        const brandColor = getComputedStyle(brand).color
        brand.remove()
        return {
          style: style.outlineStyle,
          width: style.outlineWidth,
          offset: style.outlineOffset,
          brandColor,
        }
      })
      expect(outline.style).toBe('solid')
      expect(outline.width).toBe('2px')
      expect(outline.offset).toBe('2px')
      await expect(control).toHaveCSS('outline-color', outline.brandColor)
    }

    await action.focus()
    await popup.keyboard.press('Tab')
    await popup.keyboard.press('Shift+Tab')
    await expect(action).toBeFocused()
    await expect(action).toHaveCSS('outline-color', colors.brand)
    await expect(action).toHaveCSS('outline-width', '2px')

    await root.evaluate(element => {
      element.style.fontSize = `${2 * parseFloat(getComputedStyle(element).fontSize)}px`
    })
    for (const [copy, original] of [
      [benefit, defaultBenefit],
      [handoff, defaultHandoff],
    ] as const) {
      const enlarged = await measureCopy(copy)
      expect(enlarged.size).toBeCloseTo(original.size * 2)
      expect(enlarged.lines).toBeGreaterThan(1)
      expect(enlarged.fits).toBe(true)
    }
    if (!returning) {
      expect(
        await learning.evaluate(element => {
          const bounds = element.getBoundingClientRect()
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT
          )
          const textRects: DOMRect[] = []
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.trim()) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            textRects.push(...range.getClientRects())
          }
          return textRects.every(
            (rect, index) =>
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom &&
              rect.left >= bounds.left &&
              rect.right <= bounds.right &&
              textRects
                .slice(index + 1)
                .every(
                  other =>
                    rect.right <= other.left ||
                    rect.left >= other.right ||
                    rect.bottom <= other.top ||
                    rect.top >= other.bottom
                )
          )
        })
      ).toBe(true)
    }
    for (const container of [card, root]) {
      expect(
        await container.evaluate(
          element => element.scrollWidth <= element.clientWidth
        )
      ).toBe(true)
    }
    await popup.screenshot({
      path: testInfo.outputPath(`popup-${theme}-200.png`),
      fullPage: true,
    })

    await setPreference(context, 'system')
    await expectTheme(opposite)
    await popup.emulateMedia({ colorScheme: theme })
    await expectTheme(theme)
    if (state === 'anonymous on') {
      await popup.getByRole('button', { name: /Turn off/ }).click()
      await expect(popup.getByTestId('learning-mode-enable')).toBeVisible()
    }
  })
}
