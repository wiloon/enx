import { createOverlayController } from '@/lib/overlayController'

// The overlay controller on fakes: an "element" is a plain object, a teardown
// a counter. It is driven through the same show / closed / hide operations
// content.tsx uses.

const fakeOverlay = (name: string) => ({ name, teardowns: 0 })
type FakeOverlay = ReturnType<typeof fakeOverlay>

const show = (
  controller: ReturnType<typeof createOverlayController<FakeOverlay>>,
  overlay: FakeOverlay
) =>
  controller.showAnchored(overlay, () => {
    overlay.teardowns++
  })

describe('anchored overlay', () => {
  it('tears A down once when B replaces it, and B hides once', () => {
    const controller = createOverlayController<FakeOverlay>()
    const a = fakeOverlay('a')
    const b = fakeOverlay('b')
    const aHandle = show(controller, a)
    expect(aHandle.isCurrent()).toBe(true)
    const bHandle = show(controller, b)
    expect(a.teardowns).toBe(1)
    expect(aHandle.isCurrent()).toBe(false)
    expect(bHandle.isCurrent()).toBe(true)

    controller.hideCurrent()
    controller.hideCurrent()
    expect(bHandle.isCurrent()).toBe(false)
    expect(b.teardowns).toBe(1)
    expect(a.teardowns).toBe(1)
  })

  it('is not current after its close notification, and tears down once across close and hide', () => {
    const controller = createOverlayController<FakeOverlay>()
    const a = fakeOverlay('a')
    const handle = show(controller, a)
    controller.closed(a)
    expect(handle.isCurrent()).toBe(false)
    expect(a.teardowns).toBe(1)
    controller.hideCurrent()
    expect(a.teardowns).toBe(1)
  })

  it("leaves B mounted and current when A's delayed close arrives", () => {
    const controller = createOverlayController<FakeOverlay>()
    const a = fakeOverlay('a')
    const b = fakeOverlay('b')
    show(controller, a)
    const bHandle = show(controller, b)
    controller.closed(a)
    expect(a.teardowns).toBe(1)
    expect(b.teardowns).toBe(0)
    expect(bHandle.isCurrent()).toBe(true)
    expect(controller.currentElement()).toBe(b)
  })
})

describe('pin hint and selection button', () => {
  it('mount and dismiss independently of the current popover; pin hint mounts once', () => {
    const controller = createOverlayController<FakeOverlay>()
    const popover = fakeOverlay('popover')
    const popoverHandle = show(controller, popover)

    const pin = fakeOverlay('pin')
    let pinMounts = 0
    const mountPin = () => {
      pinMounts++
      return () => {
        pin.teardowns++
      }
    }
    controller.showPinHint(mountPin)
    controller.showPinHint(mountPin)
    expect(pinMounts).toBe(1)
    expect(popoverHandle.isCurrent()).toBe(true)

    const button = fakeOverlay('button')
    controller.showSelectionButton(button, () => {
      button.teardowns++
    })
    expect(controller.selectionButtonElement()).toBe(button)
    expect(popoverHandle.isCurrent()).toBe(true)

    controller.hideSelectionButton()
    controller.hideSelectionButton()
    expect(button.teardowns).toBe(1)
    expect(controller.selectionButtonElement()).toBeNull()
    expect(pin.teardowns).toBe(0)

    controller.hidePinHint()
    controller.hidePinHint()
    expect(pin.teardowns).toBe(1)
    expect(popover.teardowns).toBe(0)
    expect(popoverHandle.isCurrent()).toBe(true)

    controller.showPinHint(mountPin)
    expect(pinMounts).toBe(2)
  })

  it('replaces a shown selection button by running its cleanup', () => {
    const controller = createOverlayController<FakeOverlay>()
    const first = fakeOverlay('first')
    const second = fakeOverlay('second')
    controller.showSelectionButton(first, () => {
      first.teardowns++
    })
    controller.showSelectionButton(second, () => {
      second.teardowns++
    })
    expect(first.teardowns).toBe(1)
    expect(controller.selectionButtonElement()).toBe(second)
  })
})

describe('active sentence highlight', () => {
  it('runs the previous cleanup on replace and each cleanup once on clear', () => {
    const controller = createOverlayController<FakeOverlay>()
    const first = jest.fn()
    const second = jest.fn()
    controller.setSentenceHighlight(first)
    controller.setSentenceHighlight(second)
    expect(first).toHaveBeenCalledTimes(1)
    controller.clearSentenceHighlight()
    controller.clearSentenceHighlight()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('forgets a cleanup that released itself', () => {
    const controller = createOverlayController<FakeOverlay>()
    const cleanup = jest.fn()
    controller.setSentenceHighlight(cleanup)
    controller.releaseSentenceHighlight(cleanup)
    controller.clearSentenceHighlight()
    expect(cleanup).not.toHaveBeenCalled()
  })
})
