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

const BOX = {
  left: 0,
  top: 0,
  right: 1000,
  bottom: 1000,
  width: 1000,
  height: 1000,
  x: 0,
  y: 0,
}

// Call at module level of a suite: stubs the popover API and, before all
// tests, the range geometry.
export const installPageStubs = () => {
// jscpd:ignore-start (popover stub mirrors suites that keep their own BOX)
  const popoverProto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void
    hidePopover?: () => void
  }
  popoverProto.showPopover ??= () => {}
  popoverProto.hidePopover ??= () => {}
  beforeAll(() => {
    Range.prototype.getClientRects = () => [BOX] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => BOX as DOMRect
  })
// jscpd:ignore-end (popover stub mirrors suites that keep their own BOX)
}

export const silenceConsole = () => {
  for (const m of ['log', 'debug', 'warn', 'error'] as const)
    jest.spyOn(console, m).mockImplementation(() => {})
}
