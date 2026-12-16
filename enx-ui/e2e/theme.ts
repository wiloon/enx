import type { Page } from '@playwright/test'

export const setDark = (page: Page, dark: boolean) =>
  page.evaluate(
    (on) => document.documentElement.classList.toggle('dark', on),
    dark
  )

// The colour a theme token paints, resolved by the browser the same way it
// resolves the element's own colour.
export const tokenColour = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${t})`
    document.body.appendChild(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  }, token)

// Light or dark for both the media query and the `dark` class the site's
// theme toggle sets.
export async function applyColourScheme(
  page: Page,
  colorScheme: 'light' | 'dark'
) {
  await page.emulateMedia({ colorScheme })
  await setDark(page, colorScheme === 'dark')
}
