// #526 / adr-046 Decision 3 (sign-in return exception): back on the origin
// tab after an ADR-020 sign-in, auto-enable runs with the page-load policy
// but leaves no error badge. These tests load the real content script
// against a jsdom page and a fake background.

import { showAllObserved } from '@/test/fakeIntersectionObserver'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import { WORD_HIGHLIGHT_KEY } from '@/config/preferences'
import {
  FakeNavigation,
  holdArticleChoiceRead,
  loadContentScript,
  loadSpaScript,
  SPA_ORIGINS,
  settle,
  spaSettle,
  type Send,
  underlined,
} from '@/test/contentPageDriver'

jest.mock('@/config/env')

type Message = { type?: string; action?: string; status?: unknown }
type Callback = (response: unknown) => void

const ARTICLE_TEXT =
  'The quick brown fox jumps over the lazy dog while the patient reader ' +
  'keeps reading this paragraph about foxes, dogs and other animals.'
const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'

let sent: Message[]
let reviewList: () => unknown
let autoEnable: boolean

const LIST_OK = { success: true, reviewWords: [['fox', 1]] }
const LIST_FAILED = { success: false, error: 'Bad gateway' }
const LIST_EXPIRED = { success: false, sessionExpired: true }

const respond = (message: Message): unknown => {
  switch (message.type) {
    case 'getReviewWords':
      return reviewList()
    case 'shouldAutoEnable':
      return { success: true, autoEnable }
    default:
      return { success: true }
  }
}

const holdResponse = (matches: (message: Message) => boolean) => {
  let release: Callback | undefined
  const original = (
    chrome.runtime.sendMessage as jest.Mock
  ).getMockImplementation()!
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      if (!release && matches(message)) {
        sent.push(message)
        release = callback
      } else original(message, callback)
    }
  )
  return {
    pending: () => release !== undefined,
    respond: (value: unknown) => {
      if (!release) throw new Error('Expected a pending background response')
      release(value)
    },
  }
}

const statuses = () =>
  sent.filter(m => m.type === 'learningModeStatus').map(m => m.status)
const errorStatuses = () =>
  statuses().filter(s => (s as { status: string }).status === 'error')
const listRequests = () => sent.filter(m => m.type === 'getReviewWords')
const finalStatus = async (send: Send) =>
  (await send({ action: 'getLearningModeStatus' })).status
const isEnabled = async (send: Send) =>
  (await send({ action: 'getPageInfo' })).isEnxEnabled

const signInReturn = (send: Send) =>
  send({ action: 'autoEnableOnSignInReturn' })

const popoverProto = HTMLElement.prototype as HTMLElement & {
  showPopover?: () => void
  hidePopover?: () => void
}
popoverProto.showPopover ??= () => {}
popoverProto.hidePopover ??= () => {}

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  autoEnable = false
  reviewList = () => LIST_OK
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      callback?.(respond(message))
    }
  )
  ;(chrome.runtime.getManifest as jest.Mock).mockReturnValue({
    version: '0.0.0-test',
  })
  ;(chrome.storage.local.get as jest.Mock).mockResolvedValue({})
  ;(chrome.storage.local.set as jest.Mock).mockResolvedValue(undefined)
  document.head.innerHTML = ''
  document.body.innerHTML = `<article><p>${ARTICLE_TEXT}</p></article>`
  delete (window as { navigation?: unknown }).navigation
})

afterEach(() => {
  // Every script loaded so far stands down, so none leaks into the next test.
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  jest.restoreAllMocks()
})

it.each(['startup', 'sign-in return', 'ordinary activation'])(
  'keeps child learning mode off on %s',
  async trigger => {
    jest.spyOn(window, 'parent', 'get').mockReturnValue({} as Window)
    autoEnable = trigger === 'startup'
    const send = await loadContentScript()
    if (trigger === 'sign-in return') {
      expect(await signInReturn(send)).toEqual({ success: true })
    }
    if (trigger === 'ordinary activation') {
      expect(await send({ action: 'enxRun' })).toMatchObject({ success: false })
    }
    await settle()
    expect(await isEnabled(send)).toBe(false)
    expect(listRequests()).toHaveLength(0)
  }
)

it.each([
  'enxRun',
  'enxStop',
  'accountChanged',
  'sessionExpired',
  'chooseArticle',
  'useAutomaticArticle',
])('ignores page-load eligibility arriving after %s', async action => {
  const held = holdResponse(message => message.type === 'shouldAutoEnable')
  const send = await loadContentScript()
  await send({ action })
  const before = statuses()
  held.respond({ success: true, autoEnable: true })
  await settle()
  expect(statuses()).toEqual(before)
  expect(await isEnabled(send)).toBe(action === 'enxRun')
})

it.each(['enxRun', 'enxStop', 'accountChanged', 'sessionExpired'])(
  'rejects a captured grant after %s',
  async action => {
    const send = await loadContentScript()
    const { generation } = await send({ action: 'captureGrantActivation' })
    expect(typeof generation).toBe('number')
    const winner = await send({ action })
    const before = statuses()
    const status = await finalStatus(send)
    const rejected = await send({
      action: 'enxRun',
      grantGeneration: generation,
    })
    expect(rejected).toMatchObject({
      success: false,
      currentness: 'superseded',
      attemptId: expect.any(String),
    })
    expect(
      await send({ action: 'validateEnxRun', attemptId: rejected.attemptId })
    ).toEqual({ currentness: 'superseded' })
    if (action === 'enxRun') {
      expect(
        await send({ action: 'validateEnxRun', attemptId: winner.attemptId })
      ).toEqual({ currentness: 'current' })
    }
    expect(await finalStatus(send)).toEqual(status)
    expect(statuses()).toEqual(before)
    expect(await isEnabled(send)).toBe(action === 'enxRun')
  }
)

it('validates a completed attempt without changing ownership', async () => {
  const send = await loadContentScript()
  const response = await send({ action: 'enxRun' })
  expect(response).toMatchObject({
    success: true,
    completed: true,
    currentness: 'current',
  })
  expect(typeof response.attemptId).toBe('string')
  const query = { action: 'validateEnxRun', attemptId: response.attemptId }
  expect(await send(query)).toEqual({ currentness: 'current' })
  expect(await send(query)).toEqual({ currentness: 'current' })
  await send({ action: 'enxStop' })
  expect(await send(query)).toEqual({ currentness: 'superseded' })
  expect(await finalStatus(send)).toEqual({ status: 'off' })
})

it.each(['enxRun', 'enxStop', 'navigation'])(
  'supersedes initial processing after %s',
  async action => {
    const held = holdResponse(message => message.type === 'getReviewWords')
    const { send, navigation } = await loadSpaScript()
    const first = send({ action: 'enxRun' })
    await spaSettle()
    expect(held.pending()).toBe(true)
    const replacement =
      action === 'navigation'
        ? navigation.navigate('http://localhost/?article=2')
        : send({ action })
    held.respond(LIST_OK)
    expect(await first).toMatchObject({
      currentness: 'superseded',
      attemptId: expect.any(String),
    })
    await replacement
  }
)

it('supersedes an attempt across navigation away and back before article choice is ready', async () => {
  const held = holdArticleChoiceRead()
  const { send, navigation } = await loadSpaScript()
  const run = send({ action: 'enxRun' })
  navigation.navigate('http://localhost/?article=2')
  navigation.navigate('http://localhost/')
  held.resolve({})
  const response = await run
  expect(response).toMatchObject({
    currentness: 'superseded',
    attemptId: expect.any(String),
  })
})

it.each(['enxRun', 'navigation'])(
  'invalidates a returned attempt after %s',
  async action => {
    const { send, navigation } = await loadSpaScript()
    const response = await send({ action: 'enxRun' })
    const query = { action: 'validateEnxRun', attemptId: response.attemptId }
    expect(await send(query)).toEqual({ currentness: 'current' })
    if (action === 'navigation')
      navigation.navigate('http://localhost/?article=2')
    else await send({ action })
    expect(await send(query)).toEqual({ currentness: 'superseded' })
    expect(await isEnabled(send)).toBe(true)
  }
)

it('keeps an attempt current across anchor navigation until the path changes', async () => {
  const originalUrl = window.location.href
  try {
    const { send, navigation } = await loadSpaScript()
    const response = await send({ action: 'enxRun' })
    const query = { action: 'validateEnxRun', attemptId: response.attemptId }
    const anchor = new URL('#paragraph', originalUrl).href
    navigation.navigate(anchor, true)
    window.history.pushState(null, '', anchor)
    expect(await send(query)).toEqual({ currentness: 'current' })

    const nextPage = new URL('/another-article', originalUrl).href
    navigation.navigate(nextPage)
    window.history.pushState(null, '', nextPage)
    expect(await send(query)).toEqual({ currentness: 'superseded' })
  } finally {
    window.history.replaceState(null, '', originalUrl)
  }
})

it('returns a current unsupported-page failure with a valid identity', async () => {
  const send = await loadContentScript({ uiOrigins: ['http://localhost'] })
  const response = await send({ action: 'enxRun' })
  expect(response).toMatchObject({
    success: false,
    reason: 'unsupported-page',
    error: expect.any(String),
    currentness: 'current',
    attemptId: expect.any(String),
  })
  expect(
    await send({ action: 'validateEnxRun', attemptId: response.attemptId })
  ).toEqual({ currentness: 'current' })
})

it.each([false, true])(
  'reports a caught rejection (superseded: %s)',
  async superseded => {
    const held = holdArticleChoiceRead()
    const send = await loadContentScript()
    const add = document.addEventListener.bind(document)
    jest
      .spyOn(document, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        if (type === 'selectionchange') {
          if (superseded) void send({ action: 'enxStop' })
          throw new Error('listener unavailable')
        }
        add(type, listener, options)
      })
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const run = send({ action: 'enxRun' })
    held.resolve({})
    expect(await run).toMatchObject({
      success: false,
      error: 'listener unavailable',
      currentness: superseded ? 'superseded' : 'current',
      attemptId: expect.any(String),
    })
  }
)

it('preserves an automatic winner sharing the captured generation', async () => {
  const held = holdResponse(message => message.type === 'shouldAutoEnable')
  const send = await loadContentScript()
  const { generation } = await send({ action: 'captureGrantActivation' })
  held.respond({ success: true, autoEnable: true })
  await settle()
  expect(await finalStatus(send)).toEqual({ status: 'ready' })
  const before = statuses()
  expect(
    await send({ action: 'enxRun', grantGeneration: generation })
  ).toMatchObject({
    success: false,
    currentness: 'superseded',
    attemptId: expect.any(String),
  })
  expect(statuses()).toEqual(before)
  expect(await finalStatus(send)).toEqual({ status: 'ready' })
  expect(listRequests()).toHaveLength(1)
})

it.each(['enxRun', 'enxStop', 'accountChanged'])(
  'a grant preparing before processing yields to %s',
  async action => {
    const held = holdArticleChoiceRead()
    const send = await loadContentScript()
    const { generation } = await send({ action: 'captureGrantActivation' })
    const grant = send({ action: 'enxRun', grantGeneration: generation })
    expect(await finalStatus(send)).toEqual({ status: 'off' })
    expect(await send({ action: 'captureGrantActivation' })).toEqual({
      generation: null,
    })
    const winner = send({ action })
    held.resolve({})
    await Promise.all([grant, winner])
    expect(await finalStatus(send)).toEqual({
      status: action === 'enxRun' ? 'ready' : 'off',
    })
    expect(listRequests()).toHaveLength(action === 'enxRun' ? 1 : 0)
    showAllObserved()
    expect(underlined()).toEqual(action === 'enxRun' ? ['fox'] : [])
  }
)

it('preserves a manual reservation before grant bootstrap completes', async () => {
  const held = holdArticleChoiceRead()
  const send = await loadContentScript()
  const manual = send({ action: 'enxRun' })
  expect(await finalStatus(send)).toEqual({ status: 'off' })
  expect(await send({ action: 'captureGrantActivation' })).toEqual({
    generation: null,
  })
  held.resolve({})
  await manual
  expect(await finalStatus(send)).toEqual({ status: 'ready' })
  showAllObserved()
  expect(underlined()).toEqual(['fox'])
})

it.each([true, false])(
  'grant bootstrap keeps the loud outcome (article: %s)',
  async hasArticle => {
    autoEnable = true
    ;(
      globalThis as typeof globalThis & { enxGrantBootstrap?: string }
    ).enxGrantBootstrap = 'pending'
    const send = await loadContentScript()
    await settle()
    expect(
      sent.filter(message => message.type === 'shouldAutoEnable')
    ).toHaveLength(0)
    const { generation } = await send({ action: 'captureGrantActivation' })
    expect(typeof generation).toBe('number')
    const body = document.body
    if (!hasArticle) body.remove()
    const result = await send({ action: 'enxRun', grantGeneration: generation })
    if (!hasArticle) document.documentElement.appendChild(body)
    expect(result).toMatchObject(
      hasArticle
        ? { success: true }
        : { success: false, reason: 'no-article-node' }
    )
    expect(await finalStatus(send)).toEqual({
      status: hasArticle ? 'ready' : 'off',
    })
    expect(statuses()).toEqual(
      hasArticle
        ? [{ status: 'processing' }, { status: 'ready' }]
        : [{ status: 'off' }]
    )
  }
)

it('preserves pending page-load auto-enable on first sign-in', async () => {
  const held = holdResponse(message => message.type === 'shouldAutoEnable')
  const send = await loadContentScript()
  await send({ action: 'firstSignIn' })
  held.respond({ success: true, autoEnable: true })
  await settle()
  expect(await isEnabled(send)).toBe(true)
  expect(statuses()).toEqual([{ status: 'processing' }, { status: 'ready' }])
})

it.each(['enxStop', 'enxRun', 'current'])(
  'honors a ready pin-hint response only while current (%s)',
  async action => {
    const held = holdResponse(
      message =>
        message.type === 'learningModeStatus' &&
        (message.status as { status: string }).status === 'ready'
    )
    const send = await loadContentScript()
    await send({ action: 'enxRun' })
    expect(held.pending()).toBe(true)
    if (action !== 'current') await send({ action })
    held.respond({ success: true, showPinHint: true })
    await settle()
    expect(document.querySelector('.enx-pin-hint') !== null).toBe(
      action === 'current'
    )
  }
)

describe('auto-enable on a sign-in return', () => {
  it('turns learning mode on', async () => {
    const send = await loadContentScript()

    expect(await signInReturn(send)).toEqual({ success: true })
    await settle()

    expect(statuses()).toEqual([{ status: 'processing' }, { status: 'ready' }])
    expect(await isEnabled(send)).toBe(true)
  })

  it('clears the signed-out badge on a page the site adapter declares out of scope', async () => {
    // enx-ui outside /reader: the Reader adapter declares it out of scope.
    const send = await loadContentScript({ uiOrigins: ['http://localhost'] })

    await signInReturn(send)
    await settle()

    expect(statuses()).toEqual([{ status: 'off' }])
    expect(listRequests()).toHaveLength(0)
  })

  it.each([false, true])('rolls back a thrown error (SPA: %s)', async spa => {
    const navigation = new FakeNavigation()
    ;(window as { navigation?: unknown }).navigation = navigation
    const send = await loadContentScript(spa ? SPA_ORIGINS : {})
    if (spa) {
      const add = navigation.addEventListener.bind(navigation)
      jest
        .spyOn(navigation, 'addEventListener')
        .mockImplementation((type, listener) => {
          add(type, listener)
          throw new Error('navigation unavailable')
        })
    } else {
      const add = document.addEventListener.bind(document)
      jest.spyOn(document, 'addEventListener').mockImplementation(((
        type,
        listener,
        options
      ) => {
        add(type, listener, options)
        if (type === 'selectionchange') throw new Error('listener unavailable')
      }) as typeof document.addEventListener)
    }
    await signInReturn(send)
    if (spa) await spaSettle()
    else await settle()
    expect(await finalStatus(send)).toEqual({ status: 'off' })
    expect(await isEnabled(send)).toBe(false)
    expect(navigation.listeners).toHaveLength(0)
  })

  it.each(['enxStop', 'enxRun'])(
    'does not publish a late sign-in return after %s',
    async action => {
      const held = holdResponse(message => message.type === 'getReviewWords')
      const send = await loadContentScript()
      await signInReturn(send)
      await settle()
      expect(held.pending()).toBe(true)
      const replacement = send({ action })
      held.respond(LIST_OK)
      await replacement
      await settle()
      expect(await isEnabled(send)).toBe(action === 'enxRun')
      expect(statuses()).toEqual(
        action === 'enxRun'
          ? [
              { status: 'processing' },
              { status: 'off' },
              { status: 'processing' },
              { status: 'ready' },
            ]
          : [{ status: 'processing' }, { status: 'off' }]
      )
    }
  )

  describe('on a static site', () => {
    it('does not roll back a newer run when an old account failure arrives', async () => {
      const held = holdResponse(message => message.type === 'getReviewWords')
      const send = await loadContentScript()
      await signInReturn(send)
      await settle()
      expect(held.pending()).toBe(true)
      await send({ action: 'accountChanged' })
      await signInReturn(send)
      await settle()
      expect(await finalStatus(send)).toEqual({ status: 'ready' })
      held.respond({ success: false, accountDisabled: true })
      await settle()
      expect(await finalStatus(send)).toEqual({ status: 'ready' })
      expect(await isEnabled(send)).toBe(true)
    })

    it('rolls back to off after an actionable failure, with no error badge', async () => {
      reviewList = () => LIST_FAILED
      const send = await loadContentScript()

      await signInReturn(send)
      await settle()

      expect(errorStatuses()).toEqual([])
      expect(await finalStatus(send)).toEqual({ status: 'off' })
      expect(await isEnabled(send)).toBe(false)
    })
  })

  describe('on an SPA site', () => {
    it('ends at off after an actionable failure but keeps watching navigations', async () => {
      reviewList = () => LIST_FAILED
      const { send, navigation } = await loadSpaScript()

      await signInReturn(send)
      await spaSettle()

      expect(errorStatuses()).toEqual([])
      expect(await finalStatus(send)).toEqual({ status: 'off' })
      expect(await isEnabled(send)).toBe(true)
      expect(navigation.listeners).toHaveLength(1)

      reviewList = () => LIST_OK
      navigation.navigate('http://localhost/?article=2')
      await spaSettle()

      expect(await finalStatus(send)).toEqual({ status: 'ready' })
    })

    it('rolls back when the session expired', async () => {
      reviewList = () => LIST_EXPIRED
      const { send, navigation } = await loadSpaScript()

      await signInReturn(send)
      await spaSettle()

      expect(errorStatuses()).toEqual([])
      expect(await finalStatus(send)).toEqual({ status: 'off' })
      expect(await isEnabled(send)).toBe(false)
      expect(navigation.listeners).toHaveLength(0)
    })

    // The newer run (a navigation's rebuild) reports first; the return
    // attempt it superseded settles after it.
    it('a superseded attempt does not clear the newer run’s status', async () => {
      reviewList = () => LIST_FAILED
      const heldPreference: ((value: unknown) => void)[] = []
      ;(chrome.storage.local.get as jest.Mock).mockImplementation(
        async (key: unknown) =>
          key === WORD_HIGHLIGHT_KEY
            ? new Promise(resolve => heldPreference.push(resolve))
            : {}
      )
      const { send, navigation } = await loadSpaScript()
      await signInReturn(send)
      await spaSettle()
      expect(heldPreference).toHaveLength(1)

      navigation.navigate('http://localhost/?article=2')
      await spaSettle()
      expect(heldPreference).toHaveLength(2)
      heldPreference[1]({})
      await settle()
      heldPreference[0]({})
      await settle()

      expect(await finalStatus(send)).toEqual({
        status: 'error',
        reason: 'lookup-failed',
      })
    })
  })
})

// The sign-in return exception must not leak into the other enable paths.
describe('other enable paths keep their error badge', () => {
  it('page-load auto-enable on an SPA site ends at error and keeps watching', async () => {
    autoEnable = true
    reviewList = () => LIST_FAILED
    const { send, navigation } = await loadSpaScript()
    await spaSettle()

    expect(await finalStatus(send)).toEqual({
      status: 'error',
      reason: 'lookup-failed',
    })
    expect(await isEnabled(send)).toBe(true)
    expect(navigation.listeners).toHaveLength(1)
  })

  it('a manual enxRun on an SPA site ends at error', async () => {
    reviewList = () => LIST_FAILED
    const { send } = await loadSpaScript()

    const response = await send({ action: 'enxRun' })
    expect(response).toMatchObject({
      success: false,
      reason: 'lookup-failed',
      currentness: 'current',
      attemptId: expect.any(String),
    })
    expect(
      await send({ action: 'validateEnxRun', attemptId: response.attemptId })
    ).toEqual({ currentness: 'current' })
    expect(await finalStatus(send)).toEqual({
      status: 'error',
      reason: 'lookup-failed',
    })
  })
})
