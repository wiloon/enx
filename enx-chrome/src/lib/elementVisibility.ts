// jsdom does not implement checkVisibility, which is what Chrome uses to
// report that an element or an ancestor is not being rendered. The walk
// covers that gap and an ancestor whose hidden attribute or style hides it.
export function hiddenThroughAncestor(element: Element, checkOpacity = false): boolean {
  if (typeof element.checkVisibility === 'function') {
    return !element.checkVisibility({
      checkOpacity,
      opacityProperty: checkOpacity,
      visibilityProperty: true,
      contentVisibilityAuto: false,
    })
  }
  const view = element.ownerDocument.defaultView
  let current: Element | null = element
  while (current) {
    if (current instanceof HTMLElement && current.hidden) return true
    if (view) {
      const style = view.getComputedStyle(current)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        (checkOpacity && style.opacity === '0') ||
        style.getPropertyValue('content-visibility') === 'hidden'
      ) {
        return true
      }
    }
    current = current.parentElement
  }
  return false
}

export function isRenderedFrame(iframe: HTMLIFrameElement): boolean {
  const { width, height } = iframe.getBoundingClientRect()
  return width > 0 && height > 0 && !hiddenThroughAncestor(iframe, true)
}
