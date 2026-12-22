// ADR-095 / #1187: a browser that never signed in turns learning mode on and
// looks a word up with no account. The fixture profile is fresh, so it has no
// Clerk session and no "signed in before" flag.
// ADR-129 Decision 4 / #1763: the anonymous popover has the 中 / EN switch.

import { test, expect } from './fixtures'
import { FIXTURE_ORIGIN, UI_ORIGIN } from './auth'
import { clickWord, enableLearningMode } from './helpers'
import { seedWords, seededChinese } from './seed'
import { setPreference } from './theme-preference'

const SAVE_PROMPT = 'Sign in to unlock more features.'
const TRANSLATE_PROMPT = 'Sign in to translate sentences and phrases.'
const ENGLISH_DEFINITION = 'Consisting of many connected parts.'

type Call = {
  url: string
  headers: Record<string, string>
  body?: string
}

for (const theme of ['light', 'dark'] as const) {
  test(`looks a word up without an account in ${theme}`, async ({
    context,
    extensionId,
    page,
  }, testInfo) => {
    seedWords()

    // Every request the worker makes, with its headers. The anonymous request
    // carries the browser's language the way a Chinese browser sends it, so the
    // server infers 中 whatever this machine's own locale is (ADR-129).
    let [worker] = context.serviceWorkers()
    if (!worker) worker = await context.waitForEvent('serviceworker')
    await worker.evaluate(definition => {
      const scope = self as unknown as { __calls: Call[]; __panelOpens: number }
      scope.__calls = []
      scope.__panelOpens = 0
      chrome.sidePanel.open = async () => {
        scope.__panelOpens++
      }
      const original = self.fetch.bind(self)
      self.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        const headers = new Headers(init?.headers)
        if (url.endsWith('/api/anonymous/dictionary/entry')) {
          headers.set('Accept-Language', 'zh-CN,zh;q=0.9')
        }
        scope.__calls.push({
          url,
          headers: Object.fromEntries(headers.entries()),
          body: typeof init?.body === 'string' ? init.body : undefined,
        })
        if (url.endsWith('/api/anonymous/dictionary/entry')) {
          const request = JSON.parse(String(init?.body))
          if (request.explanationLanguage === 'en') {
            return Response.json({
              Status: 'found',
              Word: request.word,
              English: request.word,
              ExplanationLanguage: 'en',
              PronunciationUS: 'kɑmpleks',
              Senses: [{ pos: 'adj', gloss: definition }],
            })
          }
          const response = await original(input, { ...init, headers })
          if (response.ok) {
            return Response.json({
              ...(await response.json()),
              Pronunciation: 'kɒmpleks',
            })
          }
          return response
        }
        return original(input, { ...init, headers })
      }
    }, ENGLISH_DEFINITION)

    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: FIXTURE_ORIGIN,
    })
    await setPreference(context, theme)
    await page.goto(`${UI_ORIGIN}/reader/sample`)
    // The sample page enables learning mode through its own Reader handshake.
    await expect(page.locator('html')).toHaveAttribute('data-enx-learning', 'on')
    const sample = await clickWord(page, 'walk')
    await expect(sample.getByTestId('word-popover-anonymous')).toContainText(
      SAVE_PROMPT
    )

    await page.goto(`${UI_ORIGIN}/welcome?src=install`)
    const steps = page.getByRole('listitem')
    const pin = steps.filter({ hasText: 'Pin the Catglish icon' })
    await pin.getByRole('button', { name: 'Skip', exact: true }).click()
    await enableLearningMode(page, extensionId)
    const lookup = steps.filter({ hasText: 'Click any word in the article' })
    const account = steps.filter({ hasText: 'Create your free account' })
    await expect(lookup.getByLabel('Current step')).toBeVisible()
    await expect(page.locator('html')).not.toHaveAttribute(
      'data-enx-looked-up',
      '1'
    )
    const welcome = await clickWord(page, 'walk')
    const welcomeContent = welcome.getByTestId('word-popover-content')
    const welcomeNotice = welcome.getByTestId('word-popover-anonymous')
    await expect(welcomeContent).toContainText(seededChinese('walk'))
    await expect(welcomeNotice).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute(
      'data-enx-looked-up',
      '1'
    )
    await expect(lookup.getByLabel('Done')).toBeVisible()
    await expect(account.getByLabel('Current step')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`welcome-${theme}.png`) })

    for (const [language, definition] of [
      ['Simplified Chinese', seededChinese('walk')],
      ['English', ENGLISH_DEFINITION],
    ] as const) {
      const button = welcome.getByRole('button', { name: language })
      if (language === 'English') await button.click()
      await expect(welcomeContent).toContainText(definition)
      await expect(welcomeNotice).toHaveCount(0)
      await welcome.getByTestId('word-popover-report').click()
      await expect(
        welcome.getByText('Sign in to report a dictionary issue.')
      ).toBeVisible()
      await welcome.getByRole('button', { name: 'Back', exact: true }).click()
      for (let click = 0; click < 2; click++) {
        await welcome.getByTestId('word-popover-sentence-translation').click()
        await expect(welcomeContent).toContainText(definition)
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await expect(welcomeNotice).toContainText(TRANSLATE_PROMPT)
        await expect(
          welcomeNotice.getByRole('button', { name: 'Sign in' })
        ).toBeVisible()
      }
    }
    await welcome.getByRole('button', { name: 'Close', exact: true }).click()
    const next = await clickWord(page, 'block')
    await expect(next.getByTestId('word-popover-content')).toContainText(
      ENGLISH_DEFINITION
    )
    await expect(next.getByTestId('word-popover-anonymous')).toHaveCount(0)
    const priorCalls = await worker.evaluate(
      () => (self as unknown as { __calls: Call[] }).__calls.length
    )

    // A third-party route named /welcome has the ordinary invitation too.
    const fixtureUrl = `${FIXTURE_ORIGIN}/test-page.html`
    if (theme === 'dark') {
      await page.route(`${FIXTURE_ORIGIN}/welcome`, async route => {
        await route.fulfill({ response: await page.request.get(fixtureUrl) })
      })
    }
    await page.goto(theme === 'dark' ? `${FIXTURE_ORIGIN}/welcome` : fixtureUrl)
    await enableLearningMode(page, extensionId)

    const popover = await clickWord(page, 'complex')
    await expect(popover.getByTestId('word-popover-content')).toContainText(
      seededChinese('complex')
    )
    await expect(popover.getByTestId('word-popover-anonymous')).toContainText(
      SAVE_PROMPT
    )
    await expect(
      popover.getByTestId('word-popover-anonymous-sign-in')
    ).toBeVisible()
    await expect(popover.getByTestId('word-popover-mark-known')).toHaveCount(0)

    // The switch shows the inferred language, and no save control.
    const chinese = popover.getByRole('button', { name: 'Simplified Chinese' })
    const english = popover.getByRole('button', { name: 'English' })
    await expect(chinese).toHaveAttribute('aria-pressed', 'true')
    await expect(popover.getByText('Always explain')).toHaveCount(0)

    const notice = popover.getByTestId('word-popover-anonymous')
    const signIn = notice.getByRole('button', { name: 'Sign in' })
    const header = popover.getByTestId('word-popover-header')
    const content = popover.getByTestId('word-popover-content')
    const report = popover.getByTestId('word-popover-report')
    const translate = popover.getByTestId('word-popover-sentence-translation')
    const checkReport = async () => {
      await report.click()
      const primary = popover.getByRole('button', {
        name: 'Sign in',
        exact: true,
      })
      const address = popover.getByRole('link', {
        name: 'support@catglish.com',
      })
      const copy = popover.getByRole('button', { name: 'Copy support email' })
      await expect(
        popover.getByText('Sign in to report a dictionary issue.')
      ).toBeVisible()
      const secondary = popover.getByText('Or contact us by email')
      await expect(secondary).toBeVisible()
      await expect(secondary.locator('..')).toHaveCSS('border-top-width', '1px')
      await expect
        .poll(() =>
          primary.evaluate(el => {
            const style = getComputedStyle(el)
            return (
              style.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
              el.getBoundingClientRect().width < el.parentElement!.clientWidth
            )
          })
        )
        .toBe(true)
      await expect(primary).toBeVisible()
      await expect
        .poll(() => primary.evaluate(el => Boolean(el.closest('.dark'))))
        .toBe(theme === 'dark')
      await expect(primary).toHaveClass(/bg-brand/)
      await expect(primary).toHaveClass(/rounded-md/)
      await expect(address).toHaveAttribute(
        'href',
        'mailto:support@catglish.com'
      )
      await expect(address).toHaveCSS('user-select', 'text')
      await expect(address).toHaveClass(/text-brand/)
      await expect
        .poll(() =>
          address.evaluate(el => {
            const bounds = el.getBoundingClientRect()
            return (
              bounds.left >= 0 &&
              bounds.right <= innerWidth &&
              el.scrollWidth <= el.clientWidth
            )
          })
        )
        .toBe(true)
      await expect
        .poll(() =>
          copy.evaluate(el => {
            const bounds = el.getBoundingClientRect()
            return (
              bounds.left >= 0 &&
              bounds.right <= innerWidth &&
              bounds.bottom <= innerHeight
            )
          })
        )
        .toBe(true)
      await primary.focus()
      await page.keyboard.press('Tab')
      await expect(address).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(copy).toBeFocused()
      await expect(copy).toHaveCSS('outline-style', 'solid')
      await page.keyboard.press('Enter')
      await expect(popover.getByRole('status')).toHaveText('Copied')
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe('support@catglish.com')
      await popover.getByRole('button', { name: 'Back', exact: true }).click()
    }
    for (const [language, definition, pronunciation] of [
      [chinese, seededChinese('complex'), 'kɒmpleks'],
      [english, ENGLISH_DEFINITION, 'kɑmpleks'],
    ] as const) {
      if (language === english) await english.click()
      await expect(content).toContainText(definition)
      await expect(notice).toContainText(SAVE_PROMPT)
      for (let click = 0; click < 2; click++) {
        await translate.click()
        await expect(
          header.getByRole('heading', { name: 'complex' })
        ).toBeVisible()
        await expect(header).toContainText(pronunciation)
        await expect(content).toContainText(definition)
        await expect(language).toHaveAttribute('aria-pressed', 'true')
        await expect(report).toBeVisible()
        await expect(notice).toContainText(TRANSLATE_PROMPT)
        await expect(notice).toHaveClass(/bg-muted/)
      }
      await checkReport()
      await expect(content).toContainText(definition)
      await expect(language).toHaveAttribute('aria-pressed', 'true')
      await expect(notice).toContainText(TRANSLATE_PROMPT)
    }
    await chinese.click()
    await expect(content).toContainText(seededChinese('complex'))
    await expect(notice).toContainText(SAVE_PROMPT)
    await translate.click()
    await expect(notice).toContainText(TRANSLATE_PROMPT)
    await expect(notice).toHaveClass(/bg-muted/)
    await expect
      .poll(() => notice.evaluate(el => Boolean(el.closest('.dark'))))
      .toBe(theme === 'dark')
    await page.screenshot({
      path: testInfo.outputPath(`invitation-${theme}.png`),
    })

    await page.setViewportSize({ width: 240, height: 720 })
    await expect(notice).toBeVisible()
    await expect
      .poll(() =>
        notice.evaluate(row => {
          const bounds = row.getBoundingClientRect()
          return (
            row.scrollWidth <= row.clientWidth &&
            bounds.left >= 0 &&
            bounds.right <= innerWidth
          )
        })
      )
      .toBe(true)
    await expect(signIn).toBeVisible()
    await signIn.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(signIn).toBeFocused()
    await expect(signIn).toHaveCSS('outline-style', 'solid')
    await expect(signIn).toHaveCSS('outline-width', '2px')
    await expect
      .poll(() =>
        notice
          .locator('span')
          .evaluate(
            message =>
              message.getBoundingClientRect().height >
              parseFloat(getComputedStyle(message).lineHeight)
          )
      )
      .toBe(true)
    await page.screenshot({
      path: testInfo.outputPath(`invitation-${theme}-narrow.png`),
    })

    await checkReport()
    await expect(content).toContainText(seededChinese('complex'))

    const calls = await worker.evaluate(
      () => (self as unknown as { __calls: Call[] }).__calls
    )
    expect(
      await worker.evaluate(
        () => (self as unknown as { __panelOpens: number }).__panelOpens
      )
    ).toBe(0)
    expect(
      calls.filter(call =>
        /\/api\/.*(?:ai|translate|sentence|feedback)/.test(call.url)
      )
    ).toEqual([])
    const lookups = calls
      .slice(priorCalls)
      .filter(call => call.url.endsWith('/api/anonymous/dictionary/entry'))
    expect(lookups.map(call => JSON.parse(call.body ?? '{}'))).toEqual([
      { word: 'complex' },
      { word: 'complex', explanationLanguage: 'en' },
      { word: 'complex', explanationLanguage: 'zh-Hans' },
    ])
    expect(lookups[0].headers['x-enx-device-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    )
    for (const call of calls) {
      expect(call.headers, call.url).not.toHaveProperty('authorization')
    }

    // Exercise both sign-in entry points across the two browser cases.
    if (theme === 'dark') {
      await report.click()
      await popover.getByRole('button', { name: 'Sign in' }).click()
    } else {
      await signIn.click()
    }
    await expect
      .poll(() =>
        context
          .pages()
          .some(tab =>
            tab
              .url()
              .startsWith(
                `${UI_ORIGIN}/sign-in?src=extension&redirect_url=%2Fextension%2Fconnected`
              )
          )
      )
      .toBe(true)
  })
}
