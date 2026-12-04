// A learning-mode session starts before the saved article choice has been read
// and attaches only if it is still the active session afterwards. These tests
// hold that read open and stop or restart learning mode meanwhile.

import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')

type Message = { type?: string }
type Callback = (response: unknown) => void
type Send = (request: unknown) => Promise<Record<string, unknown>>

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const LEARNING_DOCUMENT_EVENTS = ['mouseup', 'mousedown', 'keydown']

let sent: Message[]
let releaseChoice: () => void

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const settle = async () => {
  for (let i = 0; i < 10; i++) await flush()
}

class FakeNavigation {
  listeners: ((event: NavigateEvent) => void)[] = []
  added = 0
  addEventListener(_type: 'navigate', l: (event: NavigateEvent) => void) {
    this.added++
    this.listeners.push(l)
  }
  removeEventListener(_type: 'navigate', l: (event: NavigateEvent) => void) {
    this.listeners = this.listeners.filter(x => x !== l)
  }
}

const load = async (): Promise<Send> => {
  await jest.isolateModulesAsync(async () => {
    const { config } = await import('@/config/env')
    Object.assign(config, {
      rssxOrigins: ['http://localhost'],
    })
    await import('../content')
  })
  const calls = (chrome.runtime.onMessage.addListener as jest.Mock).mock.calls
  const listener = calls[calls.length - 1][0] as (
    request: unknown,
    sender: unknown,
    sendResponse: (r: unknown) => void
  ) => unknown
  return request =>
    new Promise(resolve => {
      listener(request, {}, resolve as (r: unknown) => void)
    })
}

let navigation: FakeNavigation
let colorSchemeAdds: number
let documentAdds: () => string[]

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      if (!callback) return
      if (message.type === 'getReviewWords') {
        callback({ success: true, reviewWords: [['fox', 1]] })
      } else if (message.type === 'shouldAutoEnable') {
        callback({ success: true, autoEnable: false })
      } else {
        callback({ success: true })
      }
    }
  )
  // The saved article choice is read once, when the script loads.
  const held = new Promise<Record<string, unknown>>(resolve => {
    releaseChoice = () => resolve({})
  })
  ;(chrome.storage.local.get as jest.Mock).mockReturnValue(held)
  document.head.innerHTML = ''
  document.body.innerHTML =
    '<article><p>The fox and the lazy dog sleep and the patient reader keeps reading this paragraph about animals.</p></article>'
  navigation = new FakeNavigation()
  ;(window as { navigation?: unknown }).navigation = navigation
  colorSchemeAdds = 0
  window.matchMedia = (() => ({
    addEventListener: () => {
      colorSchemeAdds++
    },
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  jest.restoreAllMocks()
  delete (window as { navigation?: unknown }).navigation
})

const watchDocument = () => {
  const added: string[] = []
  const real = document.addEventListener.bind(document)
  jest
    .spyOn(document, 'addEventListener')
    .mockImplementation(((type: string, ...rest: unknown[]) => {
      added.push(type)
      return (real as (...a: unknown[]) => void)(type, ...rest)
    }) as typeof document.addEventListener)
  documentAdds = () => added.filter(t => LEARNING_DOCUMENT_EVENTS.includes(t))
}

const processingRequests = () =>
  sent.filter(m => m.type === 'learningAccess' || m.type === 'getReviewWords')

describe('a session whose article-choice read is still pending', () => {
  it('attaches nothing and processes nothing when stopped before the read ends', async () => {
    const send = await load()
    watchDocument()

    const run = send({ action: 'enxRun' })
    await settle()
    await send({ action: 'enxStop' })
    releaseChoice()
    await run
    await settle()

    expect(documentAdds()).toEqual([])
    expect(colorSchemeAdds).toBe(0)
    expect(navigation.added).toBe(0)
    expect(processingRequests()).toEqual([])
  })

  it('lets only the newer run attach and process when stopped and restarted', async () => {
    const send = await load()
    watchDocument()

    const first = send({ action: 'enxRun' })
    await settle()
    await send({ action: 'enxStop' })
    const second = send({ action: 'enxRun' })
    await settle()
    releaseChoice()
    await Promise.all([first, second])
    await settle()
    showAllObserved()

    expect(documentAdds().filter(t => t === 'mouseup')).toHaveLength(1)
    expect(colorSchemeAdds).toBe(1)
    expect(navigation.added).toBe(1)
    expect(sent.filter(m => m.type === 'getReviewWords')).toHaveLength(1)
  })
})
