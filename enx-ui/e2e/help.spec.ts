import { test, expect } from '@playwright/test'

const guides = [
  { path: '/help', title: 'Help' },
  {
    path: '/help/install',
    title: 'Install from the Chrome Web Store',
  },
  {
    path: '/help/install/offline',
    title: 'Install manually from a ZIP file',
  },
  {
    path: '/help/get-started',
    title: 'Get started with Catglish',
    screenshots: [
      'get-started/pin-extension.png',
      'get-started/enable-reading.png',
      'get-started/word-lookup.png',
    ],
  },
  {
    path: '/help/word-lookup',
    title: 'Look up words while reading',
    screenshots: ['get-started/word-lookup.png'],
  },
  {
    path: '/help/explanation-language',
    title: 'Switch explanations between Chinese and English',
    screenshots: ['explanation-language/settings-dropdown.png'],
  },
  { path: '/help/rephrase', title: 'Rephrase into idiomatic English' },
]

for (const theme of ['light', 'dark'] as const) {
  // Widths below 768px carry @mobile (paused, see #1913).
  for (const { width, tag } of [
    { width: 375, tag: '@mobile' },
    { width: 768, tag: [] },
    { width: 1440, tag: [] },
  ]) {
    test(
      `public help is readable at ${width}px in ${theme} mode`,
      { tag },
      async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript((dark) => {
          if (dark)
            document.addEventListener('DOMContentLoaded', () =>
              document.documentElement.classList.add('dark')
            )
        }, theme === 'dark')
        for (const guide of guides) {
          await page.goto(guide.path)
          await expect(
            page.getByRole('heading', {
              level: 1,
              name: guide.title,
              exact: true,
            })
          ).toBeVisible()
          await expect(
            page.getByRole('navigation', { name: 'Help guides' })
          ).toBeVisible()
          // Below `lg` the section links live in the header menu.
          if (width < 1024) {
            await page.getByRole('button', { name: 'Open menu' }).click()
            await expect(
              page
                .getByRole('navigation', { name: 'Menu' })
                .getByRole('link', { name: 'Help', exact: true })
            ).toBeVisible()
            await page.getByRole('button', { name: 'Close menu' }).click()
          } else {
            await expect(
              page
                .getByRole('banner')
                .getByRole('link', { name: 'Help', exact: true })
            ).toBeVisible()
          }
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth
            )
          ).toBe(true)
          const figures = page.locator('figure[data-screenshot]')
          await expect(figures).toHaveCount(guide.screenshots?.length ?? 0)
          for (const [index, figure] of (await figures.all()).entries()) {
            if (guide.screenshots) {
              await expect(figure).toHaveAttribute(
                'data-screenshot',
                guide.screenshots[index]
              )
            }
            await expect(figure.locator('figcaption')).toBeVisible()
            if (!(await figure.locator('img').count())) {
              await expect(
                figure.getByText(/Screenshot coming soon:/)
              ).toBeVisible()
            }
          }
          for (const image of await figures.locator('img').all()) {
            await image.scrollIntoViewIfNeeded()
            await expect
              .poll(() =>
                image.evaluate(
                  (img: HTMLImageElement) =>
                    img.complete &&
                    img.naturalWidth > 0 &&
                    img.naturalHeight > 0
                )
              )
              .toBe(true)
          }
          await page.screenshot({
            path: `test-results/help-${guide.path.replaceAll('/', '-')}-${width}-${theme}.png`,
            animations: 'disabled',
            fullPage: true,
          })
        }
      }
    )
  }
}

test('the public guide links connect the two install paths and setup', async ({
  page,
}) => {
  await page.goto('/help')
  await page
    .getByRole('main')
    .getByRole('link', {
      name: 'Install from the Chrome Web Store',
      exact: true,
    })
    .click()
  await expect(page).toHaveURL(/\/help\/install$/)
  await expect(
    page
      .getByRole('main')
      .getByRole('link', { name: 'Open the Catglish listing' })
  ).toHaveAttribute(
    'href',
    'https://chromewebstore.google.com/detail/catglish-learn-english-as/combdcldlodkikjfhjbdbogjlfmnbjkf'
  )
  await page.getByRole('link', { name: 'Continue setup' }).click()
  await expect(page).toHaveURL(/\/welcome$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/help\/install$/)
  await page
    .getByRole('main')
    .getByRole('link', {
      name: 'Install manually from a ZIP file',
      exact: true,
    })
    .click()
  await expect(page).toHaveURL(/\/help\/install\/offline$/)
  await page.getByRole('link', { name: 'Continue setup' }).click()
  await expect(page).toHaveURL(/\/welcome$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/help\/install\/offline$/)
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Read the getting-started guide' })
    .click()
  await expect(page).toHaveURL(/\/help\/get-started$/)
  await page.getByRole('link', { name: 'open the sample article' }).click()
  await expect(page).toHaveURL(/\/reader\/sample$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/help\/get-started$/)
  await page.getByRole('link', { name: 'Open Welcome' }).click()
  await expect(page).toHaveURL(/\/welcome$/)
  const install = page.getByRole('link', { name: 'Add to Chrome', exact: true })
  await expect(install).toBeVisible()
  await expect(
    page.getByText(/With Enhanced protection enabled|Proceed with caution/)
  ).toHaveCount(0)
  const offline = page.getByRole('link', {
    name: 'Install manually from a ZIP file',
  })
  await expect(offline).toBeVisible()
  await expect(offline).toHaveAttribute('target', '_blank')
})

test('the guide navigation reaches Rephrase and links to the app tool', async ({
  page,
}) => {
  await page.goto('/help')
  await page
    .getByRole('navigation', { name: 'Help guides' })
    .getByRole('link', { name: 'Rephrase', exact: true })
    .click()
  await expect(page).toHaveURL(/\/help\/rephrase$/)
  await expect(
    page.getByRole('link', { name: 'Open Rephrase' })
  ).toHaveAttribute('href', '/rephrase')
})

test('word lookup is reachable from Help and Get started', async ({ page }) => {
  await page.goto('/help')
  const main = page.getByRole('main')
  const nav = page.getByRole('navigation', { name: 'Help guides' })
  await main.getByRole('link', { name: 'Look up words while reading' }).click()
  await expect(page).toHaveURL(/\/help\/word-lookup$/)
  await main.getByRole('link', { name: 'Explanation language' }).click()
  await expect(page).toHaveURL(/\/help\/explanation-language$/)
  await nav.getByRole('link', { name: 'Get started' }).click()
  await expect(page).toHaveURL(/\/help\/get-started$/)
  await main.getByRole('link', { name: 'Look up words while reading' }).click()
  await expect(page).toHaveURL(/\/help\/word-lookup$/)
  await nav.getByRole('link', { name: 'Help home' }).click()
  await expect(page).toHaveURL(/\/help$/)
  await nav.getByRole('link', { name: 'Word lookup' }).click()
  await expect(page).toHaveURL(/\/help\/word-lookup$/)
})
