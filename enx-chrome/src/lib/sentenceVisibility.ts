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
}

export function fragmentsVisible(fragments: readonly Fragment[]): boolean {
  const positive = fragments.filter(
    ({ rect }) => rect.right > rect.left && rect.bottom > rect.top
  )
  const first = positive[0]
  if (!first) return false
  const width =
    Math.max(...positive.map(({ rect }) => rect.right)) -
    Math.min(...positive.map(({ rect }) => rect.left))
  const height =
    Math.max(...positive.map(({ rect }) => rect.bottom)) -
    Math.min(...positive.map(({ rect }) => rect.top))
  const fits = positive.every(
    ({ clip }) =>
      width <= clip.right - clip.left && height <= clip.bottom - clip.top
  )
  if (fits) {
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

function effectiveClip(element: Element | null, doc: Document): Box {
  const viewport = doc.documentElement
  const box = {
    left: 0,
    top: 0,
    right: viewport.clientWidth,
    bottom: viewport.clientHeight,
  }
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
      box.left = Math.max(box.left, left)
      box.right = Math.min(box.right, left + ancestor.clientWidth)
    }
    if (overflowY !== 'visible') {
      box.top = Math.max(box.top, top)
      box.bottom = Math.min(box.bottom, top + ancestor.clientHeight)
    }
  }
  return box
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
    const clip = effectiveClip(text.parentElement, doc)
    for (const rect of portion.getClientRects()) {
      if (rect.width > 0 && rect.height > 0) fragments.push({ rect, clip })
    }
  }
  return fragments
}

export function isSentenceRangeVisible(range: Range): boolean {
  return fragmentsVisible(sentenceFragments(range))
}
