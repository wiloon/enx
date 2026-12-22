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
    await worker.evaluate(() => {
      const scope = self as unknown as { __calls: Call[] }
      scope.__calls = []
      const original = self.fetch.bind(self)
      self.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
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
        return original(input, { ...init, headers })
      }
    })

    await setPreference(context, theme)
    await page.goto(`${FIXTURE_ORIGIN}/test-page.html`)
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

    // EN asks the server again; the e2e server has no English dictionary, so
    // the answer is an error, and 中 brings the definition back.
    await english.click()
    await expect(popover.getByTestId('word-popover-error')).toBeVisible()
    await chinese.click()
    await expect(popover.getByTestId('word-popover-content')).toContainText(
      seededChinese('complex')
    )

    const notice = popover.getByTestId('word-popover-anonymous')
    const signIn = notice.getByRole('button', { name: 'Sign in' })
    await expect(notice).toContainText(SAVE_PROMPT)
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

    const calls = await worker.evaluate(
      () => (self as unknown as { __calls: Call[] }).__calls
    )
    const lookups = calls.filter(call =>
      call.url.endsWith('/api/anonymous/dictionary/entry')
    )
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

    await signIn.click()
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
