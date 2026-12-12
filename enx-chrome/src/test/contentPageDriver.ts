// Page-driving helpers shared by the content-script suites: clicking a word
// in jsdom, reading the CSS highlights, and the geometry/popover stubs a
// jsdom page lacks.

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
export const settle = async () => {
  for (let i = 0; i < 20; i++) await flush()
}

export const underlined = () =>
  [...CSS.highlights]
    .filter(([name]) => name.startsWith('enx-hl-'))
    .flatMap(([, h]) =>
      [...(h as unknown as Iterable<Range>)].map(r => r.toString())
    )

export const clickWord = async (paragraph: Element, word: string) => {
  const text = paragraph.firstChild!
  const offset = text.textContent!.indexOf(word) + 1
  ;(
    document as unknown as {
      caretPositionFromPoint: (x: number, y: number) => unknown
    }
  ).caretPositionFromPoint = () => ({ offsetNode: text, offset })
  paragraph.dispatchEvent(
    new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 })
  )
  await settle()
}

export const PAGE_BOX = new DOMRect(0, 0, 1000, 1000)

// Call at module level of a suite: stubs the popover API and, before all
// tests, the range geometry.
export const installPageStubs = () => {
  const popoverProto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void
    hidePopover?: () => void
  }
  for (const method of ['showPopover', 'hidePopover'] as const) {
    popoverProto[method] ??= () => {}
  }
  beforeAll(() => {
    Range.prototype.getClientRects = () => [PAGE_BOX] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => PAGE_BOX
  })
}

export const silenceConsole = () => {
  for (const m of ['log', 'debug', 'warn', 'error'] as const)
    jest.spyOn(console, m).mockImplementation(() => {})
}
