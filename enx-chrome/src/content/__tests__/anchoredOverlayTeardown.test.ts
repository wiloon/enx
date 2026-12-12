// #1453: the anchored overlay releases its own resources -- element, listeners,
// positioning -- exactly once when a newer popover replaces it, and A's
// delayed close notification never touches B. Driven through the real content
// script against jsdom, like orphanStandDown.test.ts.

import type { SiteOrigins } from '@/lib/siteAdapters'

jest.mock('@/config/env')

const stopPositioning: jest.Mock[] = []
jest.mock('@floating-ui/dom', () => {
  const actual = jest.requireActual('@floating-ui/dom')
  return {
    ...actual,
    autoUpdate: (...args: unknown[]) => {
      const stop = jest.fn(
        (actual.autoUpdate as (...a: unknown[]) => () => void)(...args)
      )
      stopPositioning.push(stop)
      return stop
    },
  }
})

// Every React root the content script creates, with its real unmount()
// wrapped so the test counts actual calls and the root still unmounts.
const createdRoots: { container: Node; unmount: jest.Mock }[] = []
jest.mock('react-dom/client', () => {
  const actual = jest.requireActual('react-dom/client')
  return {
    ...actual,
    createRoot: (container: Element, ...rest: unknown[]) => {
      const root = actual.createRoot(container, ...rest)
      const unmount = jest.fn(root.unmount.bind(root))
      root.unmount = unmount
      createdRoots.push({ container, unmount })
      return root
    },
  }
})

type Callback = (response: unknown) => void

const FOX = {
  Key: 'fox',
  English: 'fox',
  Chinese: '狐狸',
  Pronunciation: '',
  LoadCount: 1,
  Known: false,
  WordType: 0,
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const settle = async () => {
  for (let i = 0; i < 10; i++) await flush()
}

// jscpd:ignore-start (suite-local content-script loader mirroring the sibling suites)
const loadContentScript = async (origins: Partial<SiteOrigins> = {}) => {
  await jest.isolateModulesAsync(async () => {
    const { config } = await import('@/config/env')
    Object.assign(config, { rssxOrigins: [], ...origins })
    await import('../content')
  })
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  const listener = calls[calls.length - 1][0] as (
    request: unknown,
    sender: unknown,
    sendResponse: (r: unknown) => void
  ) => unknown
  return (request: unknown) =>
    new Promise(resolve => {
      listener(request, {}, resolve as (r: unknown) => void)
    })
}
// jscpd:ignore-end (suite-local content-script loader mirroring the sibling suites)

type Overlay = HTMLElement & { hidePopover: () => void }

const paragraph = () => document.querySelector('article p')!
const overlays = () =>
  Array.from(document.querySelectorAll<Overlay>('#enx-anchored-overlay'))

// The root mounted in the shadow tree of `overlay`.
const rootOf = (overlay: HTMLElement) => {
  const owned = createdRoots.filter(({ container }) => {
    const host = (container.getRootNode() as ShadowRoot).host
    return host !== undefined && (host === overlay || overlay.contains(host))
  })
  expect(owned).toHaveLength(1)
  return owned[0]
}

// jscpd:ignore-start (suite-local click and popover stubs mirroring the sibling suites)
const clickWord = async (word: string) => {
  const text = paragraph().firstChild!
  const offset = text.textContent!.indexOf(word) + 1
  ;(
    document as unknown as {
      caretPositionFromPoint: (x: number, y: number) => unknown
    }
  ).caretPositionFromPoint = () => ({ offsetNode: text, offset })
  paragraph().dispatchEvent(
    new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 })
  )
  await settle()
}

const proto = HTMLElement.prototype as HTMLElement & {
  showPopover?: () => void
  hidePopover?: () => void
}
proto.showPopover ??= () => {}
proto.hidePopover ??= () => {}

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

beforeAll(() => {
  Range.prototype.getClientRects = () => [BOX] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => BOX as DOMRect
})
// jscpd:ignore-end (suite-local click and popover stubs mirroring the sibling suites)

beforeEach(() => {
  stopPositioning.length = 0
  createdRoots.length = 0
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  ;(chrome.runtime as { id?: string }).id = 'abcdefghijklmnopqrstuvwxyzabcdef'
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: { type?: string }, callback?: Callback) => {
      if (!callback) return
      switch (message.type) {
        case 'getReviewWords':
          return callback({ success: true, reviewWords: [['fox', 1]] })
        case 'getOneWord':
          return callback({ success: true, ecp: FOX })
        default:
          return callback({ success: true })
      }
    }
  )
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  document.head.innerHTML = ''
  document.body.innerHTML =
    '<article><p>The quick brown fox jumps over the lazy fox while the ' +
    'patient reader keeps reading this paragraph about foxes.</p></article>'
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('replacing an anchored popover', () => {
  it("cleans A's resources once and leaves B working, even when A's close arrives late", async () => {
    const docAdds: [string, unknown][] = []
    const docRemoves: [string, unknown][] = []
    const realAdd = document.addEventListener.bind(document)
    const realRemove = document.removeEventListener.bind(document)
    jest
      .spyOn(document, 'addEventListener')
      .mockImplementation((type, handler, options) => {
        docAdds.push([type, handler])
        realAdd(type, handler as EventListener, options)
      })
    jest
      .spyOn(document, 'removeEventListener')
      .mockImplementation((type, handler, options) => {
        docRemoves.push([type, handler])
        realRemove(type, handler as EventListener, options)
      })
    // Each element's own toggle listeners, tracked from registration on.
    const toggles = new Map<
      EventTarget,
      { added: unknown[]; removed: unknown[] }
    >()
    const entry = (el: EventTarget) => {
      if (!toggles.has(el)) toggles.set(el, { added: [], removed: [] })
      return toggles.get(el)!
    }
    const protoAdd = HTMLElement.prototype.addEventListener
    const protoRemove = HTMLElement.prototype.removeEventListener
    jest
      .spyOn(HTMLElement.prototype, 'addEventListener')
      .mockImplementation(function (this: HTMLElement, t, h, o) {
        if (t === 'toggle') entry(this).added.push(h)
        protoAdd.call(this, t, h as EventListener, o)
      })
    jest
      .spyOn(HTMLElement.prototype, 'removeEventListener')
      .mockImplementation(function (this: HTMLElement, t, h, o) {
        if (t === 'toggle') entry(this).removed.push(h)
        protoRemove.call(this, t, h as EventListener, o)
      })

    const send = await loadContentScript()
    await send({ action: 'enxRun' })

    docAdds.length = 0
    await clickWord('quick')
    const [a] = overlays()
    expect(a).toBeDefined()
    expect(stopPositioning).toHaveLength(1)
    const aDocListeners = docAdds.filter(
      ([type]) => type === 'keydown' || type === 'click'
    )
    expect(aDocListeners.map(([type]) => type).sort()).toEqual([
      'click',
      'keydown',
    ])

    await clickWord('lazy')
    const current = overlays()
    expect(current).toHaveLength(1)
    const b = current[0]
    expect(b).not.toBe(a)
    expect(a.isConnected).toBe(false)

    // A: positioning stopped once; each document listener removed once.
    expect(stopPositioning).toHaveLength(2)
    expect(stopPositioning[0]).toHaveBeenCalledTimes(1)
    expect(stopPositioning[1]).not.toHaveBeenCalled()
    for (const [type, handler] of aDocListeners) {
      expect(
        docRemoves.filter(([t, h]) => t === type && h === handler)
      ).toHaveLength(1)
    }
    // A's own toggle listener is gone too (its element is removed, but the
    // handler must not outlive the overlay).
    const aToggle = toggles.get(a)
    expect(aToggle?.added).toHaveLength(1)
    expect(aToggle?.removed).toEqual(aToggle?.added)

    // B keeps its own listeners: Escape still hides B.
    const bHide = jest.spyOn(b, 'hidePopover')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(bHide).toHaveBeenCalledTimes(1)

    // A's delayed close arrives after B replaced it: B stays mounted and
    // current, and nothing of B is released.
    const lateClose = new Event('toggle') as Event & { newState: string }
    lateClose.newState = 'closed'
    a.dispatchEvent(lateClose)
    expect(overlays()).toEqual([b])
    expect(stopPositioning[0]).toHaveBeenCalledTimes(1)
    expect(stopPositioning[1]).not.toHaveBeenCalled()
    const bToggle = toggles.get(b)
    expect(bToggle?.removed).toHaveLength(0)
  })

  it("unmounts A's root once and cancels A's pending click-arming timer when B replaces it", async () => {
    const clickAdds: unknown[] = []
    const realAdd = document.addEventListener.bind(document)
    let holdNext = false
    const held: { id: number; fn: () => void }[] = []
    const cancelled: unknown[] = []
    jest
      .spyOn(document, 'addEventListener')
      .mockImplementation((type, handler, options) => {
        if (type === 'click') clickAdds.push(handler)
        // A's keydown listener is registered in the same synchronous run as
        // the click-arming timer, so the next 0ms timer is that one.
        if (type === 'keydown' && held.length === 0) holdNext = true
        realAdd(type, handler as EventListener, options)
      })
    const realSetTimeout = window.setTimeout.bind(window)
    jest
      .spyOn(window, 'setTimeout')
      .mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (holdNext && !ms) {
          holdNext = false
          const id = -1000 - held.length
          held.push({ id, fn })
          return id
        }
        return realSetTimeout(fn, ms, ...rest)
      }) as unknown as typeof window.setTimeout)
    const realClear = window.clearTimeout.bind(window)
    jest.spyOn(window, 'clearTimeout').mockImplementation(id => {
      cancelled.push(id)
      realClear(id)
    })
    const send = await loadContentScript()
    await send({ action: 'enxRun' })

    await clickWord('quick')
    const [a] = overlays()
    expect(a).toBeDefined()
    expect(held).toHaveLength(1)
    const aRoot = rootOf(a)
    expect(aRoot.unmount).not.toHaveBeenCalled()
    clickAdds.length = 0

    await clickWord('lazy')
    const [b] = overlays()
    expect(b).not.toBe(a)
    // A's root unmounted exactly once, A's pending timer cancelled.
    const bRoot = rootOf(b)
    expect(aRoot.unmount).toHaveBeenCalledTimes(1)
    expect(bRoot.unmount).not.toHaveBeenCalled()
    expect(cancelled).toContain(held[0].id)

    // A's delayed close leaves B's root and overlay intact.
    a.dispatchEvent(
      Object.assign(new Event('toggle'), { newState: 'closed' })
    )
    expect(overlays()).toEqual([b])
    expect(aRoot.unmount).toHaveBeenCalledTimes(1)
    expect(bRoot.unmount).not.toHaveBeenCalled()
  })
})
