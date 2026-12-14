// ADR-087: a word popover mounted by the real content script follows the ENX
// theme, and a mounted popover is retagged when the preference or the system
// scheme changes.

import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import { THEME_PREFERENCE_KEY } from '@/config/preferences'
import {
  clickWord,
  installPageStubs,
  loadContentScript,
  lookupAnswer,
  settle,
  silenceConsole,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

installPageStubs()

type Message = { type?: string; action?: string; word?: string }
type Callback = (response: unknown) => void
type StorageListener = (
  changes: Record<string, { newValue?: unknown }>,
  area: string
) => void

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const ARTICLE_TEXT =
  'The quick fox jumps over the lazy dog while the patient reader keeps ' +
  'reading this paragraph about animals.'

let systemDark: boolean
let mediaListeners: (() => void)[]

const installMatchMedia = () => {
  mediaListeners = []
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: jest.fn((query: string) => ({
      get matches() {
        return systemDark
      },
      media: query,
      addEventListener: (_type: string, l: () => void) => {
        mediaListeners.push(l)
      },
      removeEventListener: (_type: string, l: () => void) => {
        mediaListeners = mediaListeners.filter(x => x !== l)
      },
    })),
  })
}

const storageListeners = () =>
  (chrome.storage.onChanged.addListener as jest.Mock).mock.calls.map(
    c => c[0] as StorageListener
  )

const storeTheme = (preference: string) =>
  storageListeners().forEach(l =>
    l({ [THEME_PREFERENCE_KEY]: { newValue: { preference, updatedAt: 1 } } }, 'local')
  )

const setSystemDark = (dark: boolean) => {
  systemDark = dark
  mediaListeners.forEach(l => l())
}

// The mount point inside the open popover's shadow root.
const popoverTheme = () => {
  const host = document.querySelector('#enx-anchored-overlay')!
  return host.shadowRoot!.querySelector('div')!.classList.contains('dark')
    ? 'dark'
    : 'light'
}

const openPopover = async (stored: unknown) => {
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue(
    stored === undefined ? {} : { [THEME_PREFERENCE_KEY]: stored }
  )
  const send = await loadContentScript()
  expect(await send({ action: 'enxRun' })).toMatchObject({ success: true })
  await settle()
  await clickWord(document.querySelector('article p')!, 'fox')
  expect(document.querySelector('#enx-anchored-overlay')).not.toBeNull()
}

beforeEach(() => {
  silenceConsole()
  systemDark = false
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      const answer =
        message.type === 'getReviewWords'
          ? { success: true, reviewWords: [] }
          : message.type === 'getOneWord'
            ? lookupAnswer(message.word)
            : message.type === 'shouldAutoEnable'
              ? { success: true, autoEnable: false }
              : { success: true }
      callback?.(answer)
    }
  )
  ;(chrome.storage.onChanged.addListener as jest.Mock).mockClear()
  ;(chrome.storage.onChanged.removeListener as jest.Mock).mockClear()
  document.head.innerHTML = ''
  document.body.innerHTML = `<article><p>${ARTICLE_TEXT}</p></article>`
  delete (window as { navigation?: unknown }).navigation
  installMatchMedia()
})

afterEach(() => {
  document.querySelector('#enx-anchored-overlay')?.remove()
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  jest.restoreAllMocks()
})

describe('word popover theme (ADR-087)', () => {
  it('mounts dark when the stored preference is dark, whatever the system', async () => {
    await openPopover({ preference: 'dark', updatedAt: 1 })
    expect(popoverTheme()).toBe('dark')
  })

  it('mounts light when the stored preference is light under a dark system', async () => {
    systemDark = true
    await openPopover({ preference: 'light', updatedAt: 1 })
    expect(popoverTheme()).toBe('light')
  })

  it('retags a mounted popover on a storage change', async () => {
    await openPopover({ preference: 'light', updatedAt: 1 })
    expect(popoverTheme()).toBe('light')

    storeTheme('dark')
    expect(popoverTheme()).toBe('dark')
  })

  it('retags a mounted popover when the system scheme changes under system', async () => {
    await openPopover(undefined)
    expect(popoverTheme()).toBe('light')

    setSystemDark(true)
    expect(popoverTheme()).toBe('dark')
    setSystemDark(false)
    expect(popoverTheme()).toBe('light')
  })

  it('ignores the system scheme once the preference is explicit', async () => {
    await openPopover({ preference: 'light', updatedAt: 1 })
    setSystemDark(true)
    expect(popoverTheme()).toBe('light')
  })

  it('removes its listeners when the script stands down as an orphan', async () => {
    await openPopover(undefined)
    const before = mediaListeners.length
    expect(before).toBeGreaterThan(0)
    const removed = (chrome.storage.onChanged.removeListener as jest.Mock).mock
      .calls.length

    ;(chrome.runtime as { id?: string }).id = undefined
    document.dispatchEvent(new Event(STAND_DOWN_EVENT))
    ;(chrome.runtime as { id?: string }).id = LIVE_ID

    expect(mediaListeners).toHaveLength(0)
    expect(
      (chrome.storage.onChanged.removeListener as jest.Mock).mock.calls.length
    ).toBeGreaterThan(removed)
  })
})
