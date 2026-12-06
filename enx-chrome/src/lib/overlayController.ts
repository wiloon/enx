// The content script's overlay state: the one current anchored overlay (word
// popover, selection hint, anonymous sign-in), the pin hint and selection
// translate button in their own slots, and the active sentence highlight.
// DOM creation, event wiring and React rendering stay with the caller, which
// passes in a teardown for each thing it mounts. Every teardown is bound to
// the overlay that registered it and runs at most once, so a late close of a
// replaced overlay cannot touch its replacement.

export interface AnchoredOverlayHandle {
  // True while this overlay is the current one: not replaced, closed or hidden.
  isCurrent: () => boolean
}

interface AnchoredEntry<E> {
  element: E
  teardown: () => void
  done: boolean
}

export interface OverlayController<E> {
  // Makes `element` the current anchored overlay, tearing down the previous one.
  showAnchored: (element: E, teardown: () => void) => AnchoredOverlayHandle
  // The browser reported `element` closed (its 'toggle' event).
  closed: (element: E) => void
  hideCurrent: () => void
  currentElement: () => E | null

  // Mounts the pin hint unless one is already shown; `mount` returns its teardown.
  showPinHint: (mount: () => () => void) => void
  hidePinHint: () => void

  showSelectionButton: (element: E, cleanup: () => void) => void
  hideSelectionButton: () => void
  selectionButtonElement: () => E | null

  setSentenceHighlight: (cleanup: () => void) => void
  // The highlight cleanup ran by itself; forget it without running it again.
  releaseSentenceHighlight: (cleanup: () => void) => void
  clearSentenceHighlight: () => void
}

export const createOverlayController = <E>(): OverlayController<E> => {
  let current: AnchoredEntry<E> | null = null
  let pinHintTeardown: (() => void) | null = null
  let selectionButton: { element: E; cleanup: () => void } | null = null
  let sentenceHighlightCleanup: (() => void) | null = null

  const finish = (entry: AnchoredEntry<E>) => {
    if (entry.done) return
    entry.done = true
    if (current === entry) current = null
    entry.teardown()
  }

  const hideSelectionButton = () => {
    const button = selectionButton
    selectionButton = null
    button?.cleanup()
  }

  const clearSentenceHighlight = () => {
    const cleanup = sentenceHighlightCleanup
    sentenceHighlightCleanup = null
    cleanup?.()
  }

  return {
    showAnchored: (element, teardown) => {
      if (current) finish(current)
      const entry: AnchoredEntry<E> = { element, teardown, done: false }
      current = entry
      return { isCurrent: () => current === entry }
    },
    closed: element => {
      if (current && current.element === element) finish(current)
    },
    hideCurrent: () => {
      if (current) finish(current)
    },
    currentElement: () => current?.element ?? null,

    showPinHint: mount => {
      if (pinHintTeardown) return
      pinHintTeardown = mount()
    },
    hidePinHint: () => {
      const teardown = pinHintTeardown
      pinHintTeardown = null
      teardown?.()
    },

    showSelectionButton: (element, cleanup) => {
      hideSelectionButton()
      selectionButton = { element, cleanup }
    },
    hideSelectionButton,
    selectionButtonElement: () => selectionButton?.element ?? null,

    setSentenceHighlight: cleanup => {
      clearSentenceHighlight()
      sentenceHighlightCleanup = cleanup
    },
    releaseSentenceHighlight: cleanup => {
      if (sentenceHighlightCleanup === cleanup) sentenceHighlightCleanup = null
    },
    clearSentenceHighlight,
  }
}
