import { scaled } from './timeout-scale'
import { test, expect, type Page } from '@playwright/test'

const bar = (page: Page) => page.getByTestId('navigation-progress')

/** Hold every /pricing request until release() is called. */
async function holdPricing(page: Page) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  // page.route's predicate receives a URL, not a Route.
  await page.route(
    (url) => url.pathname === '/pricing',
    async (route) => {
      await gate
      await route.continue()
    }
  )
  return { release }
}

async function clickPricing(page: Page) {
  // Prefer the footer next/link so the click is a client navigation (the bar's
  // real target). The header Pricing item is a plain <a> (full document load).
  await page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'Pricing' })
    .click()
}

test.describe('navigation progress bar', () => {
  test('shows a top bar above the header while a slow navigation is pending', async ({
    page,
  }) => {
    const held = await holdPricing(page)
    await page.goto('/')
    const header = page.locator('header').first()
    const headerYBefore = (await header.boundingBox())!.y

    try {
      const navigation = clickPricing(page)

      await expect(bar(page)).toBeVisible({ timeout: scaled(5000) })
      const box = await bar(page).boundingBox()
      expect(box).not.toBeNull()
      expect(box!.y).toBe(0)

      const topmost = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="navigation-progress"]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(
          r.left + r.width / 2,
          r.top + Math.min(1, r.height / 2)
        )
        return hit?.closest('[data-testid="navigation-progress"]') != null
      })
      expect(topmost).toBe(true)

      expect((await header.boundingBox())!.y).toBe(headerYBefore)

      held.release()
      await navigation
      await expect(page).toHaveURL(/\/pricing/)
      await expect(bar(page)).toHaveCount(0)
    } finally {
      held.release()
    }
  })

  test('does not flash the bar on a fast navigation', async ({ page }) => {
    // Every page renders per request (ADR-105) and next dev compiles on first
    // visit, so warm the target: only a warm render is the "fast" case.
    await page.goto('/privacy')
    await page.goto('/')

    // Observe in the page from before the click, so a bar shown at any moment
    // is recorded; the marker proves the click stayed in this document.
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      w.__sameDocument = true
      w.__sawBar = false
      const selector = '[data-testid="navigation-progress"]'
      new MutationObserver(() => {
        if (document.querySelector(selector)) w.__sawBar = true
      }).observe(document.documentElement, { childList: true, subtree: true })
    })

    // / and the legal pages share one root layout, so this is a client
    // navigation. /pricing is not a fast target: it loads data from enx-api
    // on each request.
    await page
      .getByRole('contentinfo')
      .getByRole('link', { name: 'Privacy Policy' })
      .click()
    await expect(page).toHaveURL(/\/privacy/)
    await expect(
      page.getByRole('heading', { level: 1, name: /Privacy/ })
    ).toBeVisible()
    // Give a late-showing bar time to appear before asserting it never did.
    // eslint-disable-next-line no-restricted-syntax -- Fixed wait: asserts the bar never shows; no event marks "won't".
    await page.waitForTimeout(1000)
    await expect(bar(page)).toHaveCount(0)
    const state = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      return { same: w.__sameDocument, saw: w.__sawBar }
    })
    expect(state).toEqual({ same: true, saw: false })
  })

  test('sweeps a brand-coloured segment across a fainter track', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const held = await holdPricing(page)
    await page.goto('/')
    try {
      const navigation = clickPricing(page)

      await expect(bar(page)).toBeVisible({ timeout: scaled(5000) })
      const colours = await bar(page).evaluate((el) => {
        const sweep = el.firstElementChild
        return {
          track: getComputedStyle(el).backgroundColor,
          sweep: sweep ? getComputedStyle(sweep).backgroundColor : null,
          running: el
            .getAnimations({ subtree: true })
            .some((animation) => animation.playState === 'running'),
        }
      })
      expect(colours.running).toBe(true)
      expect(colours.sweep).not.toBeNull()
      // Same colour on track and sweep makes the animation invisible.
      expect(colours.sweep).not.toBe(colours.track)

      held.release()
      await navigation
      await expect(bar(page)).toHaveCount(0)
    } finally {
      held.release()
    }
  })

  test('uses a static bar under prefers-reduced-motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const held = await holdPricing(page)
    await page.goto('/')
    try {
      const navigation = clickPricing(page)

      await expect(bar(page)).toBeVisible({ timeout: scaled(5000) })
      const running = await bar(page).evaluate((el) =>
        el
          .getAnimations({ subtree: true })
          .some((animation) => animation.playState === 'running')
      )
      expect(running).toBe(false)

      held.release()
      await navigation
      await expect(bar(page)).toHaveCount(0)
    } finally {
      held.release()
    }
  })

  test('sweeps in the dark --brand token when .dark is on html', async ({
    page,
  }) => {
    const held = await holdPricing(page)
    await page.goto('/')
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    try {
      const navigation = clickPricing(page)

      await expect(bar(page)).toBeVisible({ timeout: scaled(5000) })
      const matchesBrand = await bar(page).evaluate((bar) => {
        const el = bar.firstElementChild
        if (!el) return false
        const probe = document.createElement('div')
        probe.style.backgroundColor = 'var(--brand)'
        document.body.appendChild(probe)
        const ok =
          getComputedStyle(el).backgroundColor ===
          getComputedStyle(probe).backgroundColor
        probe.remove()
        return ok
      })
      expect(matchesBrand).toBe(true)

      held.release()
      await navigation
      await expect(bar(page)).toHaveCount(0)
    } finally {
      held.release()
    }
  })
})
