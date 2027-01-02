import { test, expect } from '@playwright/test'

const wordPopover = {
  file: 'get-started/word-lookup.png',
  description: /word popover.*Chinese definition/i,
}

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
    placeholders: [
      'get-started/pin-extension.png',
      'get-started/enable-reading.png',
    ],
    screenshots: [wordPopover],
  },
  {
    path: '/help/word-lookup',
    title: 'Look up words while reading',
    screenshots: [wordPopover],
  },
  {
    path: '/help/explanation-language',
    title: 'Switch explanations between Chinese and English',
    screenshots: [
      {
        file: 'explanation-language/settings-dropdown.png',
        description: /Settings.*language dropdown/i,
      },
      {
        file: 'explanation-language/lookup-switch.png',
        description: /Word Lookup.*Always explain in English/i,
      },
    ],
  },
  { path: '/help/rephrase', title: 'Rephrase into idiomatic English' },
  { path: '/help/saved-links', title: 'Save links and find them again' },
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
          const article = page.getByRole('article')
          const figures = article.locator('figure[data-screenshot]')
          for (const file of guide.placeholders ?? []) {
            const figure = article.locator(`figure[data-screenshot="${file}"]`)
            await expect(figure.locator('figcaption')).toBeVisible()
            await expect(
              figure.getByText(/Screenshot coming soon:/)
            ).toBeVisible()
          }
          for (const { file, description } of guide.screenshots ?? []) {
            const figure = article.locator(`figure[data-screenshot="${file}"]`)
            const image = figure.getByRole('img', { name: description })
            await expect(image).toBeVisible()
            await image.scrollIntoViewIfNeeded()
            await expect(figure.locator('figcaption')).toBeVisible()
            await expect(
              figure.getByText(/Screenshot coming soon:/)
            ).toHaveCount(0)
            await expect
              .poll(() =>
                image.evaluate((img: HTMLImageElement) => {
                  const column = img.closest('article')!.getBoundingClientRect()
                  const imageBox = img.getBoundingClientRect()
                  return (
                    img.complete &&
                    img.naturalWidth > 0 &&
                    img.naturalHeight > 0 &&
                    imageBox.left >= column.left &&
                    imageBox.right <= column.right
                  )
                })
              )
              .toBe(true)
          }
          await expect(figures).toHaveCount(
            (guide.screenshots?.length ?? 0) + (guide.placeholders?.length ?? 0)
          )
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

test('saved links guide is reachable from Help and the Help guides bar', async ({
  page,
}) => {
  await page.goto('/help')
  const heading = page.getByRole('heading', {
    level: 1,
    name: 'Save links and find them again',
    exact: true,
  })
  await page
    .getByRole('main')
    .getByRole('link', {
      name: 'Save links and find them again',
      exact: true,
    })
    .click()
  await expect(page).toHaveURL(/\/help\/saved-links$/)
  await expect(heading).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Open Saved Links' })
  ).toHaveAttribute('href', '/saved')
  await page.goto('/help')
  await page
    .getByRole('navigation', { name: 'Help guides' })
    .getByRole('link', { name: 'Saved links', exact: true })
    .click()
  await expect(page).toHaveURL(/\/help\/saved-links$/)
  await expect(heading).toBeVisible()
})
