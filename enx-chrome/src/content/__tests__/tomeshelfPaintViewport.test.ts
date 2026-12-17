/** @jest-environment jsdom */

import { watchTomeshelfPaintViewport } from '../tomeshelfPaintViewport'

it('tracks the clipped viewport, transfers scroll ownership and ignores callbacks after stop', () => {
  const clip = document.createElement('div')
  const reader = document.createElement('div')
  const article = document.createElement('article')
  const viewport = document.documentElement
  document.body.append(clip)
  clip.append(reader)
  reader.append(article)
  for (const element of [viewport, document.body, clip, reader, article]) {
    element.style.overflow = 'visible'
    element.style.overflowX = 'visible'
    element.style.overflowY = 'visible'
  }
  clip.style.overflowX = 'clip'
  reader.style.overflowX = 'auto'
  Object.assign(article.style, {
    overflowX: 'auto',
    columnWidth: '240px',
    writingMode: 'horizontal-tb',
  })

  let readerExtent = 240
  Object.defineProperty(article, 'computedStyleMap', {
    value: () => new Map([['block-size', '96px']]),
  })
  for (const [element, width] of [
    [document.documentElement, 1000],
    [clip, 210],
    [reader, 240],
    [article, 240],
  ] as const) {
    Object.defineProperties(element, {
      clientWidth: { configurable: true, value: width },
      clientHeight: { configurable: true, value: 96 },
      scrollWidth: {
        configurable: true,
        get: () => (element === reader ? readerExtent : width),
      },
    })
  }

  let resizeQueued!: () => void
  let frameQueued!: FrameRequestCallback
  let frameId = 0
  const disconnect = jest.fn()
  const observe = jest.fn()
  const originalResizeObserver = globalThis.ResizeObserver
  globalThis.ResizeObserver = jest.fn(callback => {
    resizeQueued = callback
    return { observe, disconnect }
  })
  const request = jest
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation(callback => {
      frameQueued = callback
      return ++frameId
    })
  const cancel = jest
    .spyOn(window, 'cancelAnimationFrame')
    .mockImplementation(() => {})
  const update = jest.fn()

  const stop = watchTomeshelfPaintViewport(article, update)
  try {
    expect(update).toHaveBeenLastCalledWith({
      left: 0,
      top: 0,
      right: 210,
      bottom: 96,
    })
    expect(observe).toHaveBeenCalledWith(reader)
    article.dispatchEvent(new Event('scroll'))
    frameQueued(0)

    readerExtent = 720
    resizeQueued()
    frameQueued(0)
    request.mockClear()
    article.dispatchEvent(new Event('scroll'))
    expect(request).not.toHaveBeenCalled()
    reader.dispatchEvent(new Event('scroll'))
    expect(request).toHaveBeenCalledTimes(1)

    stop()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledWith(frameId)
    update.mockClear()
    request.mockClear()
    frameQueued(0)
    resizeQueued()
    window.dispatchEvent(new Event('resize'))
    reader.dispatchEvent(new Event('scroll'))
    expect(update).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  } finally {
    clip.remove()
    globalThis.ResizeObserver = originalResizeObserver
    request.mockRestore()
    cancel.mockRestore()
  }
})
