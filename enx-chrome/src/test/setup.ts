import '@testing-library/jest-dom'
import { TextDecoder, TextEncoder } from 'util'
import { webcrypto } from 'crypto'
import { FakeIntersectionObserver } from './fakeIntersectionObserver'

global.TextEncoder = TextEncoder as typeof global.TextEncoder
global.TextDecoder = TextDecoder as typeof global.TextDecoder
global.crypto = webcrypto as Crypto

// CSS Custom Highlight API shim (ADR-011): jsdom implements neither
// `Highlight` nor `CSS.highlights`. `Highlight` is a set of ranges;
// `CSS.highlights` is a maplike of name -> Highlight. The real objects
// carry rendering behaviour we can't exercise without layout, but the
// registry bookkeeping (which names hold which ranges) is testable.
class HighlightShim extends Set<Range> {
  priority = 0
  constructor(...ranges: Range[]) {
    super(ranges)
  }
}
if (typeof globalThis.Highlight === 'undefined') {
  globalThis.Highlight = HighlightShim as unknown as typeof Highlight
}
if (typeof globalThis.CSS === 'undefined') {
  globalThis.CSS = { highlights: new Map() } as unknown as typeof CSS
} else if (!globalThis.CSS.highlights) {
  globalThis.CSS.highlights = new Map() as unknown as HighlightRegistry
}

globalThis.IntersectionObserver =
  FakeIntersectionObserver as unknown as typeof IntersectionObserver
beforeEach(() => {
  FakeIntersectionObserver.instances = []
})

// Mock Chrome APIs
;(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: 'abcdefghijklmnopqrstuvwxyzabcdef',
    sendMessage: jest.fn(),
    lastError: undefined as { message: string } | undefined,
    onMessage: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
    onMessageExternal: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
    onInstalled: {
      addListener: jest.fn(),
    },
    onStartup: {
      addListener: jest.fn(),
    },
    getManifest: jest.fn(() => ({ version: '0.0.0-test' })),
    getURL: jest.fn((path: string) => `chrome-extension://test/${path}`),
    getContexts: jest.fn(async () => []),
    ContextType: { SIDE_PANEL: 'SIDE_PANEL' },
  },
  cookies: {
    onChanged: { addListener: jest.fn(), removeListener: jest.fn() },
  },
  identity: {
    launchWebAuthFlow: jest.fn(),
  },
  action: {
    onClicked: {
      addListener: jest.fn(),
    },
    setBadgeText: jest.fn(),
    setBadgeBackgroundColor: jest.fn(),
    setTitle: jest.fn(),
    getUserSettings: jest.fn(),
  },
  commands: {
    getAll: jest.fn(async () => []),
    onCommand: {
      addListener: jest.fn(),
    },
  },
  contextMenus: {
    create: jest.fn(),
    onClicked: {
      addListener: jest.fn(),
    },
  },
  sidePanel: {
    open: jest.fn(),
    close: jest.fn(async () => undefined),
    setOptions: jest.fn(async () => undefined),
    getOptions: jest.fn(async () => ({})),
    onOpened: { addListener: jest.fn(), removeListener: jest.fn() },
    onClosed: { addListener: jest.fn(), removeListener: jest.fn() },
  },
  windows: {
    getCurrent: jest.fn(),
    update: jest.fn(),
  },
  notifications: {
    create: jest.fn(),
    clear: jest.fn(),
    onClicked: {
      addListener: jest.fn(),
    },
  },
  storage: {
    local: {
      get: jest.fn(),
      set: jest.fn(),
      remove: jest.fn(),
      clear: jest.fn(),
    },
    session: {
      get: jest.fn(),
      set: jest.fn(),
      remove: jest.fn(),
    },
    sync: {
      get: jest.fn(),
      set: jest.fn(),
      remove: jest.fn(),
    },
    onChanged: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
  },
  tabs: {
    query: jest.fn(),
    sendMessage: jest.fn(),
    create: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    onUpdated: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
    onActivated: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
    onRemoved: {
      addListener: jest.fn(),
      removeListener: jest.fn(),
    },
  },
  scripting: {
    executeScript: jest.fn(),
    registerContentScripts: jest.fn(),
    unregisterContentScripts: jest.fn(),
    getRegisteredContentScripts: jest.fn(),
  },
  permissions: {
    request: jest.fn(),
    remove: jest.fn(),
    contains: jest.fn(),
    getAll: jest.fn(),
    onAdded: {
      addListener: jest.fn(),
    },
    onRemoved: {
      addListener: jest.fn(),
    },
  },
}

if (!global.fetch) {
  global.fetch = jest.fn()
}
