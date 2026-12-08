import { expect, type Page } from '@playwright/test'

// The document itself does not scroll sideways.
export async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  expect(overflow).toBeLessThanOrEqual(0)
}

// Lines of text in an element: its height (less its padding when asked) over
// its line height. Runs in the page, so it uses nothing outside itself.
export const renderedLines = (el: Element, excludePadding: boolean) => {
  const style = getComputedStyle(el)
  const padding = excludePadding
    ? parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    : 0
  const content = el.getBoundingClientRect().height - padding
  return Math.round(content / parseFloat(style.lineHeight))
}
