import type {
  LocateOperation,
  ScrollPosition,
  SentenceLocateDeps,
} from '@/lib/sentenceLocate'
import { selectedTextPortions } from '@/lib/rangeUtils'
import {
  fittingFragments,
  fragmentsVisible,
  revealDelta,
  sentenceFragments,
} from '@/lib/sentenceVisibility'

function targets(range: Range): Element[] {
  const doc = range.startContainer.ownerDocument!
  const view = doc.defaultView!
  const elements = new Set<Element>()
  for (const { text, start, end } of selectedTextPortions(range)) {
    if (start >= end) continue
    for (
      let el = text.parentElement;
      el && el !== doc.documentElement;
      el = el.parentElement
    ) {
      if (el === doc.scrollingElement) continue
      const { overflowX, overflowY } = view.getComputedStyle(el)
      if (
        [overflowX, overflowY].some(value =>
          ['auto', 'scroll', 'hidden', 'overlay'].includes(value)
        )
      )
        elements.add(el)
    }
  }
  const depth = (element: Element) => {
    let count = 0
    for (
      let parent = element.parentElement;
      parent;
      parent = parent.parentElement
    )
      count++
    return count
  }
  return [...elements].sort((a, b) => depth(b) - depth(a))
}

function position(target: Window | Element): ScrollPosition {
  return 'scrollX' in target
    ? { target, x: target.scrollX, y: target.scrollY }
    : { target, x: target.scrollLeft, y: target.scrollTop }
}

function scrollTargets(range: Range) {
  return [...targets(range), range.startContainer.ownerDocument!.defaultView!]
}

function settle(view: Window) {
  return new Promise<void>(resolve =>
    view.requestAnimationFrame(() =>
      view.requestAnimationFrame(() => resolve())
    )
  )
}

function move(
  range: Range,
  target: Window | Element,
  operation: LocateOperation
) {
  const fragments = sentenceFragments(range)
  const fitting = fittingFragments(fragments)
  const selected = fitting ? fragments : fragments.slice(0, 1)
  const viewport = 'scrollX' in target
  const rects = selected
    .filter(({ element }) => viewport || (element && target.contains(element)))
    .map(({ rect }) => rect)
  if (!rects.length) return
  const bounds = viewport ? { left: 0, top: 0 } : target.getBoundingClientRect()
  const left = bounds.left + (viewport ? 0 : target.clientLeft)
  const top = bounds.top + (viewport ? 0 : target.clientTop)
  const width = viewport
    ? target.document.documentElement.clientWidth
    : target.clientWidth
  const height = viewport
    ? target.document.documentElement.clientHeight
    : target.clientHeight
  const delta = revealDelta(
    rects,
    { left, top, right: left + width, bottom: top + height },
    fitting
  )
  const { x, y } = position(target)
  operation.mutate(() =>
    target.scrollTo({
      left: x + delta.x,
      top: y + delta.y,
      behavior: 'instant',
    })
  )
}

export function createSentenceScroll(): Pick<
  SentenceLocateDeps,
  'snapshotScroll' | 'reveal' | 'restore'
> {
  return {
    snapshotScroll: range => scrollTargets(range).map(position),
    async reveal(range, operation, resolve) {
      const view = range.startContainer.ownerDocument!.defaultView!
      // Pagination may replace text or scrollports after a scroll frame.
      for (let pass = 0; pass < 4; pass++) {
        const fresh = resolve()
        if (!fresh) throw new Error('Sentence range disappeared')
        for (const target of scrollTargets(fresh))
          move(fresh, target, operation)
        await settle(view)
        const settled = resolve()
        if (!settled) throw new Error('Sentence range disappeared')
        if (fragmentsVisible(sentenceFragments(settled))) return
      }
    },
    async restore(saved, operation) {
      const view = saved.find(({ target }) => 'scrollX' in target)
        ?.target as Window
      for (let pass = 0; pass < 4 && !operation.signal.aborted; pass++) {
        for (const { target, x, y } of saved) {
          operation.mutate(() => {
            if ('scrollX' in target || target.isConnected)
              target.scrollTo({ left: x, top: y, behavior: 'instant' })
          })
        }
        await settle(view)
        if (
          saved.every(({ target, x, y }) => {
            const now = position(target)
            return now.x === x && now.y === y
          })
        )
          return
      }
    },
  }
}
