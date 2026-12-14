import type { Locator, Page } from '@playwright/test'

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

// WCAG contrast of an element's text against the page's own background.
// Colours are resolved through a canvas, so whatever Chrome serialises
// (rgb, oklab, color(srgb ...) from color-mix) comes back as plain RGBA.
export const textContrast = (target: Locator) =>
  target.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    })!
    const rgba = (css: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = css
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return { r, g, b, a: a / 255 }
    }
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const f = (c: number) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const bg = rgba(getComputedStyle(document.body).backgroundColor)
    const fg = rgba(getComputedStyle(el).color)
    const mix = (k: 'r' | 'g' | 'b') => fg[k] * fg.a + bg[k] * (1 - fg.a)
    const l1 = lum({ r: mix('r'), g: mix('g'), b: mix('b') })
    const l2 = lum(bg)
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  })

// Light or dark for both the media query and the `dark` class the site's
// theme toggle sets.
export async function applyColourScheme(
  page: Page,
  colorScheme: 'light' | 'dark'
) {
  await page.emulateMedia({ colorScheme })
  await setDark(page, colorScheme === 'dark')
}
