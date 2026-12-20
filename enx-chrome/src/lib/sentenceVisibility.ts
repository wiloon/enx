import { selectedTextPortions } from './rangeUtils'

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

interface Fragment {
  rect: Box
  clip: Box
  available: { width: number; height: number }
  element?: Element
}

export function fittingFragments(positive: readonly Fragment[]): boolean {
  const width =
    Math.max(...positive.map(({ rect }) => rect.right)) -
    Math.min(...positive.map(({ rect }) => rect.left))
  const height =
    Math.max(...positive.map(({ rect }) => rect.bottom)) -
    Math.min(...positive.map(({ rect }) => rect.top))
  return positive.every(
    ({ available }) => width <= available.width && height <= available.height
  )
}

export function fragmentsVisible(fragments: readonly Fragment[]): boolean {
  const positive = fragments.filter(
    ({ rect }) => rect.right > rect.left && rect.bottom > rect.top
  )
  const first = positive[0]
  if (!first) return false
  if (fittingFragments(positive)) {
    return positive.every(
      ({ rect, clip }) =>
        rect.left >= clip.left &&
        rect.right <= clip.right &&
        rect.top >= clip.top &&
        rect.bottom <= clip.bottom
    )
  }
  const { rect, clip } = first
  return (
    rect.left >= clip.left &&
    rect.top >= clip.top &&
    Math.min(rect.right, clip.right) > rect.left &&
    Math.min(rect.bottom, clip.bottom) > rect.top
  )
}

function effectiveClip(element: Element | null, doc: Document) {
  const viewport = doc.documentElement
  const box = {
    left: 0,
    top: 0,
    right: viewport.clientWidth,
    bottom: viewport.clientHeight,
  }
  const available = { width: box.right, height: box.bottom }
  for (
    let ancestor = element;
    ancestor && ancestor !== viewport;
    ancestor = ancestor.parentElement
  ) {
    const { overflowX, overflowY } = doc.defaultView!.getComputedStyle(ancestor)
    if (overflowX === 'visible' && overflowY === 'visible') continue
    const bounds = ancestor.getBoundingClientRect()
    const left = bounds.left + ancestor.clientLeft
    const top = bounds.top + ancestor.clientTop
    if (overflowX !== 'visible') {
      available.width = Math.min(available.width, ancestor.clientWidth)
      box.left = Math.max(box.left, left)
      box.right = Math.min(box.right, left + ancestor.clientWidth)
    }
    if (overflowY !== 'visible') {
      available.height = Math.min(available.height, ancestor.clientHeight)
      box.top = Math.max(box.top, top)
      box.bottom = Math.min(box.bottom, top + ancestor.clientHeight)
    }
  }
  return { clip: box, available }
}

export function sentenceFragments(range: Range): Fragment[] {
  if (range.collapsed || !range.commonAncestorContainer.isConnected) return []
  const fragments: Fragment[] = []
  const doc =
    range.startContainer.ownerDocument ?? (range.startContainer as Document)
  if (!doc.defaultView) return []
  for (const { text, start, end } of selectedTextPortions(range)) {
    if (start >= end) continue
    const portion = doc.createRange()
    portion.setStart(text, start)
    portion.setEnd(text, end)
    const geometry = effectiveClip(text.parentElement, doc)
    for (const rect of portion.getClientRects()) {
      if (rect.width > 0 && rect.height > 0)
        fragments.push({
          rect,
          ...geometry,
          element: text.parentElement ?? undefined,
        })
    }
  }
  return fragments
}

export function isSentenceRangeVisible(range: Range): boolean {
  return fragmentsVisible(sentenceFragments(range))
}

export function revealDelta(
  rects: readonly Box[],
  port: Box,
  fitting: boolean
) {
  const axis = (start: number, end: number, low: number, high: number) => {
    if (!fitting || start < low) return Math.floor(start - low)
    return Math.max(0, Math.ceil(end - high))
  }
  return {
    x: axis(
      Math.min(...rects.map(rect => rect.left)),
      Math.max(...rects.map(rect => rect.right)),
      port.left,
      port.right
    ),
    y: axis(
      Math.min(...rects.map(rect => rect.top)),
      Math.max(...rects.map(rect => rect.bottom)),
      port.top,
      port.bottom
    ),
  }
}
