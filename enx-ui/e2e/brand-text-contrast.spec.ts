import type { Locator, Page } from '@playwright/test'
import { test, expect, skipWithoutLogin } from './fixtures'
import { applyColourScheme } from './theme'
import { stubReturningUser } from './welcome-fixtures'

const LIGHT_MINIMUM = 4.5
// Pre-fix Chromium ratios, in default, hover, active and (offer only) focus order.
const DARK_BADGE = [7.7822469335754665, 5.251373995362007, 4.234520748625485]
const DARK_OFFER = [
  7.047068037315526, 7.047068037315526, 4.036616946039807, 7.047068037315526,
]

async function contrast(text: Locator) {
  return text.evaluate(async (element) => {
    const layers: Element[] = []
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.push(node)
    }
    await Promise.all(
      layers.flatMap((node) =>
        node
          .getAnimations()
          .map((animation) => animation.finished.catch(() => undefined))
      )
    )

    // Let Chromium convert computed CSS colours (including OKLCH) to sRGB.
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const pixel = canvas.getContext('2d', { willReadFrequently: true })!
    const rgba = (colour: string) => {
      pixel.clearRect(0, 0, 1, 1)
      pixel.fillStyle = colour
      pixel.fillRect(0, 0, 1, 1)
      return Array.from(
        pixel.getImageData(0, 0, 1, 1).data,
        (value) => value / 255
      )
    }
    const over = (front: number[], back: number[]) => {
      const alpha = front[3] + back[3] * (1 - front[3])
      return [
        ...front
          .slice(0, 3)
          .map((channel, i) =>
            alpha
              ? (channel * front[3] + back[i] * back[3] * (1 - front[3])) /
                alpha
              : 0
          ),
        alpha,
      ]
    }

    // Composite each opacity group over its own background before applying
    // the group's opacity. Compare a solid text pixel with the adjacent fill.
    let ink = rgba(getComputedStyle(element).color)
    let fill = [0, 0, 0, 0]
    for (const layer of layers) {
      const style = getComputedStyle(layer)
      const background = rgba(style.backgroundColor)
      ink = over(ink, background)
      fill = over(fill, background)
      ink[3] *= Number(style.opacity)
      fill[3] *= Number(style.opacity)
    }

    const luminance = (colour: number[]) =>
      over(colour, [1, 1, 1, 1])
        .slice(0, 3)
        .reduce((sum, channel, i) => {
          const linear =
            channel <= 0.04045
              ? channel / 12.92
              : ((channel + 0.055) / 1.055) ** 2.4
          return sum + linear * [0.2126, 0.7152, 0.0722][i]
        }, 0)
    const values = [luminance(ink), luminance(fill)]
    return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)
  })
}

async function check(text: Locator, label: string, minimum = LIGHT_MINIMUM) {
  await expect(text).toBeVisible()
  const ratio = await contrast(text)
  console.log(`${label}: ${ratio}:1`)
  expect.soft(ratio, label).toBeGreaterThanOrEqual(minimum)
}

async function checkPointerStates(
  page: Page,
  text: Locator,
  target: Locator,
  label: string,
  minima: number[] = []
) {
  await check(text, `${label} default`, minima[0])
  await target.hover()
  await check(text, `${label} hover`, minima[1])
  await page.mouse.down()
  try {
    expect(await target.evaluate((node) => node.matches(':active'))).toBe(true)
    await check(text, `${label} active`, minima[2])
  } finally {
    await page.mouse.move(0, 0)
    await page.mouse.up()
  }
}

const badge = (page: Page) => page.getByText('Beta', { exact: true })
const offerName = 'View this page in English'

async function checkOffer(
  page: Page,
  role: 'link' | 'button',
  label: string,
  minima?: number[]
) {
  const offer = page
    .getByTestId('ui-language-bar')
    .getByRole(role, { name: offerName })
  await checkPointerStates(page, offer, offer, label, minima)
  await offer.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(offer).toBeFocused()
  expect(await offer.evaluate((node) => node.matches(':focus-visible'))).toBe(
    true
  )
  await check(offer, `${label} focus`, minima?.[3])
  await page.keyboard.press('Enter')
}

// Each Playwright page starts with fresh cookies and local storage.
test.use({ locale: 'en-US', colorScheme: 'light' })

test('public Beta badges meet light contrast', async ({ page }) => {
  for (const path of ['/beta', '/zh/beta']) {
    await page.goto(path)
    await check(badge(page), `${path} badge`)
  }
})

test('light language link meets contrast and opens English Beta via keyboard', async ({
  page,
}) => {
  await page.goto('/zh/beta')
  await checkOffer(page, 'link', '/zh/beta light offer')
  await expect(page).toHaveURL('/beta')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
})

test('compact badge and in-place language button meet light contrast', async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: 'catglish_ui_language', value: 'zh', url: baseURL! }])
  await page.goto('/join/abc')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
  await check(badge(page), '/join/abc badge')
  await checkOffer(page, 'button', '/join/abc light offer')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page).toHaveURL('/join/abc')
})

test('welcome badge meets light contrast through the brand link states', async ({
  page,
}) => {
  await page.goto('/welcome')
  const brand = page.getByRole('link', { name: 'Catglish Beta' })
  await checkPointerStates(
    page,
    brand.getByText('Beta', { exact: true }),
    brand,
    '/welcome light badge'
  )
})

test('sidebar badge meets light contrast @signed-in', async ({
  page,
  signedIn,
}) => {
  skipWithoutLogin(test)
  void signedIn
  await stubReturningUser(page)
  await page.goto('/app')
  await check(badge(page), '/app sidebar badge')
})

test('dark brand text preserves contrast in interactive states', async ({
  page,
}) => {
  await page.goto('/welcome')
  const brand = page.getByRole('link', { name: 'Catglish Beta' })
  await expect(brand).toBeVisible()
  await applyColourScheme(page, 'dark')
  await checkPointerStates(
    page,
    brand.getByText('Beta', { exact: true }),
    brand,
    '/welcome dark badge',
    DARK_BADGE
  )

  await page.goto('/zh/beta')
  await expect(page.getByTestId('ui-language-bar')).toBeVisible()
  await applyColourScheme(page, 'dark')
  await checkOffer(page, 'link', '/zh/beta dark offer', DARK_OFFER)
})
