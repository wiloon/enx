interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

export function intersectsPaintBox(rects: DOMRectList, box: Box): boolean {
  return Array.from(rects).some(
    rect =>
      rect.width > 0 &&
      rect.height > 0 &&
      rect.left < box.right &&
      rect.right > box.left &&
      rect.top < box.bottom &&
      rect.bottom > box.top
  )
}

const clientBox = (element: Element): Box => {
  const rect = element.getBoundingClientRect()
  const left = rect.left + element.clientLeft
  const top = rect.top + element.clientTop
  return {
    left,
    top,
    right: left + element.clientWidth,
    bottom: top + element.clientHeight,
  }
}

const scrolls = (overflow: string) =>
  ['auto', 'scroll', 'hidden'].includes(overflow)

function ancestorsOf(article: Element): Element[] {
  const ancestors = []
  for (
    let element: Element | null = article;
    element;
    element = element.parentElement
  ) {
    ancestors.push(element)
  }
  return ancestors
}

function resolveViewport(ancestors: readonly Element[]) {
  const styled = ancestors.map(element => ({
    element,
    style: getComputedStyle(element),
  }))
  // Typed OM preserves auto block sizes, unlike getComputedStyle. Follow
  // column flex items up to the element that supplies their available height.
  function hasConstrainedBlockSize(index: number): boolean {
    const { element, style } = styled[index]
    if (
      !['auto', undefined].includes(
        element.computedStyleMap().get('block-size')?.toString()
      ) ||
      style.maxBlockSize !== 'none'
    )
      return true

    const parent = styled[index + 1]
    return (
      !!parent &&
      ['flex', 'inline-flex'].includes(parent.style.display) &&
      parent.style.flexDirection.startsWith('column') &&
      (Number(style.flexGrow) > 0 || Number(style.flexShrink) > 0) &&
      // An automatic minimum can prevent the item from shrinking into
      // the parent’s content box despite a nonzero flex-shrink.
      element.clientHeight <=
        parent.element.clientHeight -
          parseFloat(parent.style.paddingTop) -
          parseFloat(parent.style.paddingBottom) +
          1 &&
      hasConstrainedBlockSize(index + 1)
    )
  }

  const paginated = styled.some(
    ({ style }, index) =>
      style.writingMode.startsWith('horizontal') &&
      (style.columnWidth !== 'auto' || Number(style.columnCount) > 1) &&
      hasConstrainedBlockSize(index)
  )
  if (!paginated) return null

  const candidates = styled.filter(({ style }) => scrolls(style.overflowX))
  const owner =
    candidates.find(({ element }) => element.scrollWidth > element.clientWidth)
      ?.element ??
    candidates[0]?.element ??
    ancestors[0]
  const box = clientBox(owner)
  for (const { element, style } of styled) {
    if (
      element === owner ||
      (style.overflowX === 'visible' && style.overflowY === 'visible')
    )
      continue
    const clip = clientBox(element)
    if (style.overflowX !== 'visible') {
      box.left = Math.max(box.left, clip.left)
      box.right = Math.min(box.right, clip.right)
    }
    if (style.overflowY !== 'visible') {
      box.top = Math.max(box.top, clip.top)
      box.bottom = Math.min(box.bottom, clip.bottom)
    }
  }
  box.left = Math.max(box.left, 0)
  box.top = Math.max(box.top, 0)
  box.right = Math.min(box.right, document.documentElement.clientWidth)
  box.bottom = Math.min(box.bottom, document.documentElement.clientHeight)
  return { owner, box }
}

export function isTomeshelfPaginated(article: Element): boolean {
  return resolveViewport(ancestorsOf(article)) !== null
}

export function watchTomeshelfPaintViewport(
  article: Element,
  update: (box: Box | null) => void,
  refreshTextNodes?: () => void,
  captureHighlightRefresh?: () => (() => void) | undefined,
  resizeOnly = false
) {
  const ancestors = ancestorsOf(article)
  let owner: Element | undefined
  let pending: { id: number; restore: (() => void) | undefined } | undefined
  let stopped = false
  let observingText = false
  let textChanged = false
  let resized = true
  const mutations =
    refreshTextNodes &&
    new MutationObserver(() => {
      textChanged = true
      schedule()
    })

  function refresh(restore: (() => void) | undefined) {
    pending = undefined
    if (stopped) return
    const viewport = resolveViewport(ancestors)
    if (!resizeOnly && viewport?.owner !== owner) {
      owner?.removeEventListener('scroll', schedule)
      owner = viewport?.owner
      owner?.addEventListener('scroll', schedule)
    }
    // ADR-155: a page-start marker can split or merge Text nodes without
    // changing the viewport or article text. Coalesce these with scroll/resize.
    if (viewport && refreshTextNodes && mutations) {
      const pendingRecords = mutations.takeRecords()
      if (!observingText || textChanged || pendingRecords.length) {
        refreshTextNodes()
        resized = true
      }
      if (!observingText) {
        mutations.observe(article, {
          subtree: true,
          childList: true,
          characterData: true,
        })
        observingText = true
      }
    } else if (observingText) {
      mutations?.disconnect()
      observingText = false
    }
    textChanged = false
    update(viewport?.box ?? null)
    if (viewport && resized) restore?.()
    resized = false
  }

  function schedule() {
    if (stopped) return
    const restore = captureHighlightRefresh?.()
    if (pending) {
      if (pending.restore === restore) return
      cancelAnimationFrame(pending.id)
    }
    // A frame belongs to the mark that was active when it was scheduled.
    // A later resize of a replacement mark must get its own refresh.
    const scheduled = { id: 0, restore }
    pending = scheduled
    scheduled.id = requestAnimationFrame(() => {
      if (pending === scheduled) refresh(restore)
    })
  }

  function scheduleResize() {
    resized = true
    schedule()
  }

  const resize = new ResizeObserver(scheduleResize)
  ancestors.forEach(element => resize.observe(element))
  window.addEventListener('resize', scheduleResize)
  refresh(captureHighlightRefresh?.())
  return () => {
    stopped = true
    if (pending) cancelAnimationFrame(pending.id)
    pending = undefined
    mutations?.disconnect()
    resize.disconnect()
    owner?.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', scheduleResize)
  }
}
