// A learning-mode session starts before the saved article choice has been read
// and attaches only if it is still the active session afterwards. These tests
// hold that read open and stop or restart learning mode meanwhile.

import { createLearningModeActivation } from '@/background/learningModeActivation'
import { handleExactDocumentOperation } from '@/background/documentOperations'
import {
  captureLearningModeAction,
  type ActivationMessage,
  type ActivationReply,
  type SelectedStartup,
} from '@/lib/learningModeActivation'
import { TOGGLE_LEARNING_MODE_COMMAND } from '@/lib/learningModeCommand'
import { deferred } from '@/test/deferred'
import { DOCUMENT_DISCOVERY_MARKER, readDocumentDiscoveryMarker } from '@/lib/documentDiscovery'
import { grantBootstrapIntent } from '@/lib/grantBootstrap'
import type { ActivationDocumentScope } from '@/lib/learningModeActivation'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import type { DiscoverySelection } from '@/lib/siteAdapters'
import {
  clickWord,
  installPageStubs,
  loadContentScript,
  lookupAnswer,
  SPA_ORIGINS,
  type Send,
} from '@/test/contentPageDriver'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')
jest.mock('@/lib/auth/selectWorkerAuth', () => jest.requireActual('@/test/fakeWorkerAuth'))
let mockResolveSelected: (() => DiscoverySelection) | undefined
let mockTopSelector: string | undefined
let mockTopReady: string | undefined
let mockBeforeReadability: (() => Promise<void>) | undefined
jest.mock('../loadReadability', () => ({
  loadReadability: async () => {
    await mockBeforeReadability?.()
    return jest.requireActual<typeof import('../loadReadability')>('../loadReadability').loadReadability()
  },
}))
jest.mock('@/lib/siteAdapters', () => {
  const actual = jest.requireActual<typeof import('@/lib/siteAdapters')>('@/lib/siteAdapters')
  return {
    ...actual,
    resolveSiteAdapter: (...args: Parameters<typeof actual.resolveSiteAdapter>) => ({
      ...actual.resolveSiteAdapter(...args),
      resolveSelectedDocument: mockResolveSelected,
      ...(args[2]?.page === document && mockTopSelector && {
        contentSelector: mockTopSelector,
        readySelector: mockTopReady,
      }),
    }),
  }
})

type Message = { type?: string }
type Callback = (response: unknown) => void

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const LEARNING_DOCUMENT_EVENTS = ['mouseup', 'mousedown', 'keydown']

let sent: Message[]
let releaseChoice: (values?: Record<string, string>) => void
let autoEnable: boolean

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const settle = async () => {
  for (let i = 0; i < 10; i++) await flush()
}
installPageStubs()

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

const load = (): Promise<Send> => loadContentScript(SPA_ORIGINS)

let navigation: FakeNavigation
let colorSchemeAdds: number
let documentAdds: () => string[]

beforeEach(() => {
  jest.mocked(chrome.storage.session.get).mockResolvedValue({})
  mockResolveSelected = undefined
  mockTopSelector = undefined
  mockTopReady = undefined
  mockBeforeReadability = undefined
  delete (globalThis as ActivationDocumentScope).enxActivationNavigation
  delete (globalThis as ActivationDocumentScope).enxActivationOwner
  grantBootstrapIntent('take')
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  sent = []
  autoEnable = false
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  ;(chrome.runtime.sendMessage as jest.Mock).mockImplementation(
    (message: Message, callback?: Callback) => {
      sent.push(message)
      if (!callback) return
      if (message.type === 'getReviewWords') {
        callback({ success: true, reviewWords: [['fox', 1]] })
      } else if (message.type === 'getOneWord') {
        callback(lookupAnswer('fox'))
      } else if (message.type === 'shouldAutoEnable') {
        callback({ success: true, autoEnable })
      } else {
        callback({ success: true })
      }
    }
  )
  // The saved article choice is read once, when the script loads.
  const held = new Promise<Record<string, unknown>>(resolve => {
    releaseChoice = (values = {}) => resolve(values)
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

it('records a current off attempt when the popup finds no eligible selected document', async () => {
  mockResolveSelected = () => ({ eligible: true, selection: null })
  grantBootstrapIntent('set')
  const send = await load()
  releaseChoice()
  const run = await send({
    action: 'activateLearningMode',
    activationId: 'popup-start',
    approval: readDocumentDiscoveryMarker('', true).activation,
    selectedTopDocumentId: 'original',
  })
  expect(run).toMatchObject({ success: false, reason: 'no-article-node', currentness: 'current' })
  await expect(send({ action: 'getLearningModeStatus' })).resolves.toEqual({
    status: { status: 'off' },
  })
  await expect(send({
    action: 'validateEnxRun', activationId: 'popup-start', attemptId: run.attemptId,
  })).resolves.toEqual({ currentness: 'current' })
})

function selectFrame() {
  const iframe = document.createElement('iframe')
  iframe.src = '/mail-body'
  const container = document.createElement('section')
  container.append(iframe)
  document.body.append(container)
  const child = iframe.contentDocument!
  child.open()
  child.write('<!doctype html><html><body></body></html>')
  child.close()
  mockResolveSelected = () => ({ eligible: true, selection: { iframe, document: child } })
  return { iframe, child }
}

it.each(['retry', 'terminal', 'cancel', 'deselected'])('starts only the selected document through the exact relay (%s)', async mode => {
  grantBootstrapIntent('set')
  const { iframe, child } = selectFrame()
  const injected = deferred<void>()
  const accepted = deferred<void>()
  const cancelled = deferred<void>()
  let release = () => {}
  const start = jest.fn().mockImplementationOnce(async () => {
    if (mode === 'deselected') {
      accepted.resolve()
      await new Promise<void>(resolve => { release = resolve })
      return { ok: true }
    }
    throw new Error(mode === 'terminal' ? 'Message port closed' : 'Receiving end does not exist')
  }).mockResolvedValue({ ok: true })
  const runtime = jest.mocked(chrome.runtime.sendMessage)
  const ordinary = runtime.getMockImplementation()!
  runtime.mockImplementation((...args: Parameters<typeof ordinary>) => {
    const [request, callback] = args
    if (!['probeDocumentDiscovery', 'injectExactDocument', 'relayExactDocument'].includes(request.type)) {
      return ordinary(...args)
    }
    void handleExactDocumentOperation(request, { tab: { id: 7 }, frameId: 0, documentId: 'original' }, {
      probe: async () => [{
        documentId: 'selected-child', frameId: 4, url: child.URL,
        token: child.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER),
      }],
      inject: async () => { injected.resolve() },
      relay: async (_tab, documentId, message) => {
        expect(documentId).toBe('selected-child')
        if (message.action === 'startSelectedChild') return start(message)
        cancelled.resolve()
        return { success: true }
      },
    }).then(callback)
  })
  const send = await load()
  releaseChoice()
  const run = send({
    action: 'activateLearningMode', activationId: 'selected',
    approval: readDocumentDiscoveryMarker('', true).activation,
    selectedTopDocumentId: 'original',
  })
  if (mode === 'cancel') {
    await Promise.race([injected.promise, run])
    await settle()
    await send({ action: 'enxStop' })
  }
  if (mode === 'deselected') {
    await accepted.promise
    iframe.hidden = true
    await cancelled.promise
    release()
  }
  await expect(run).resolves.toMatchObject({
    success: mode === 'retry',
    currentness: mode === 'cancel' || mode === 'deselected' ? 'superseded' : 'current',
  })
  expect(start).toHaveBeenCalledTimes(mode === 'retry' ? 2 : 1)
  if (mode === 'retry') await send({ action: 'enxStop' })
})

async function loadWorker(signedOut = false) {
  ;(chrome.permissions.getAll as jest.Mock).mockResolvedValue({ origins: [] })
  ;(chrome.scripting.getRegisteredContentScripts as jest.Mock).mockResolvedValue([])
  let auth!: typeof import('@/test/fakeWorkerAuth')
  await jest.isolateModulesAsync(async () => {
    auth = await import('@/test/fakeWorkerAuth')
    auth.createClient.mockResolvedValue(signedOut ? {
      ...auth.fakeSession(null),
      hasSession: () => false,
      classifySession: async () => 'absent',
    } : auth.fakeSession('reader'))
    await import('@/background/background')
  })
  return {
    auth,
    receive: jest.mocked(chrome.runtime.onMessage.addListener).mock.lastCall![0],
    external: jest.mocked(chrome.runtime.onMessageExternal.addListener).mock.lastCall![0],
    tabActivated: jest.mocked(chrome.tabs.onActivated.addListener).mock.lastCall![0],
    command: jest.mocked(chrome.commands.onCommand.addListener).mock.lastCall![0],
  }
}

async function selectedStartupHarness(loadPage = load) {
  const { iframe, child } = selectFrame()
  const resolveSelection = mockResolveSelected!
  mockResolveSelected = jest.fn(resolveSelection)
  grantBootstrapIntent('set')
  const top = await loadPage()
  const scope = globalThis as ActivationDocumentScope
  const topOwner = scope.enxActivationOwner
  grantBootstrapIntent('set')
  const frame = await loadPage()
  scope.enxActivationOwner = topOwner
  ;(chrome.action.getUserSettings as jest.Mock).mockResolvedValue({ isOnToolbar: true })
  const badge = jest.mocked(chrome.action.setBadgeText).mockClear()
  const topSender = { tab: { id: 7 }, frameId: 0, documentId: 'top' }
  const childSender = { ...topSender, frameId: 4, documentId: 'child' }
  const popupSender = { url: chrome.runtime.getURL('popup.html'), documentId: 'popup' }
  let worker = await loadWorker()
  const request = (message: unknown, sender: chrome.runtime.MessageSender) =>
    new Promise(resolve => worker.receive(message, sender, resolve))

  jest.mocked(chrome.scripting.executeScript).mockImplementation(async ({ target }) => {
    const topHit = { ...topSender, result: readDocumentDiscoveryMarker('', true) }
    if (!target.allFrames) return [topHit]
    return [topHit, {
      ...childSender,
      result: { url: child.URL, token: child.documentElement.getAttribute(DOCUMENT_DISCOVERY_MARKER) },
    }]
  })
  const sendFrame: Send = async message => {
    await Promise.resolve() // Chrome delivers messages independently of the sender's call stack.
    // Run the child listener in its own content module with a non-self parent.
    // jsdom shares the article fixture between these two content modules.
    const parent = Object.getOwnPropertyDescriptor(window, 'parent')!
    Object.defineProperty(window, 'parent', { configurable: true, value: {} })
    try {
      return frame(message)
    } finally {
      Object.defineProperty(window, 'parent', parent)
    }
  }
  let childNotification = Promise.resolve()
  jest.mocked(chrome.tabs.query).mockResolvedValue([{ id: 7 } as chrome.tabs.Tab])
  const relays = jest.mocked(chrome.tabs.sendMessage).mockClear().mockImplementation(async (_tab, message, options) => {
    if (!options) {
      void childNotification.then(() => sendFrame(message))
      return top(message)
    }
    if (options.frameId === 0 || options.documentId === topSender.documentId) return top(message)
    if (options.documentId === childSender.documentId) return sendFrame(message)
    throw new Error('Receiving end does not exist')
  })

  const processing = deferred<Callback>()
  let holdProcessing = true
  let learningAccess = 'anonymous'
  let useWorkerAccess = false
  let startup: SelectedStartup | undefined
  const runtime = jest.mocked(chrome.runtime.sendMessage)
  const ordinary = runtime.getMockImplementation()!
  runtime.mockImplementation((...args: Parameters<typeof ordinary>) => {
    const [message, callback] = args
    switch (message.type) {
      case 'learningAccess':
        if (holdProcessing) {
          holdProcessing = false
          processing.resolve(callback)
        } else if (useWorkerAccess) {
          void request(message, childSender).then(callback)
        } else callback({ access: learningAccess })
        return
      case 'authorizeSelectedChild':
        startup = message.startup
        void request(message, childSender).then(callback)
        return
      case 'learningModeStatus':
      case 'probeDocumentDiscovery':
      case 'relayExactDocument':
        void request(message, topSender).then(callback)
        return
      default:
        return ordinary(...args)
    }
  })
  return {
    top, badge, iframe, child, childSender, request, relays, processing, sendFrame,
    setAccess: (access: string) => { learningAccess = access },
    useWorkerAccess: () => { useWorkerAccess = true },
    delayChildNotification: (until: Promise<void>) => { childNotification = until },
    sendActivation: (message: ActivationMessage) =>
      request(message, popupSender) as Promise<ActivationReply>,
    get startup() { return startup! },
    get worker() { return worker },
    async restartWorker(signedOut = false) { worker = await loadWorker(signedOut) },
  }
}

const popupAction = (harness: Awaited<ReturnType<typeof selectedStartupHarness>>, operation?: 'observe') =>
  captureLearningModeAction({ tabId: 7, source: 'popup' }, harness.sendActivation, operation)

function genericFrame(harness: Awaited<ReturnType<typeof selectedStartupHarness>>) {
  mockResolveSelected = undefined
  const article = document.querySelector('article')!
  harness.child.body.innerHTML = article.outerHTML
  jest.spyOn(harness.iframe, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 100))
  return article
}

it.each(['no-article-node', 'no-words'])('starts only the child after top-level %s', async reason => {
  const harness = await selectedStartupHarness(loadContentScript.bind(null, {}))
  const article = genericFrame(harness)
  if (reason === 'no-article-node') mockTopSelector = '#missing'
  else article.remove()
  // The harness shares the live jsdom page between the two script instances.
  const send = harness.relays.getMockImplementation()!
  const removed = jest.spyOn(document, 'removeEventListener')
  harness.relays.mockImplementation((tab, message, options) => {
    if (message.action === 'startSelectedChild') {
      expect(removed.mock.calls.filter(([type]) => type === 'mouseup')).toHaveLength(1)
      mockTopSelector = undefined
      document.body.append(article)
    }
    return send(tab, message, options)
  })
  releaseChoice()
  const running = popupAction(harness).complete()
  void harness.processing.promise.then(resume => resume({ access: 'anonymous' }))
  await expect(running).resolves.toMatchObject({ kind: 'success' })
  await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({ status: { status: 'ready' } })
  expect(harness.relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild'))
    .toEqual([[7, { action: 'startSelectedChild', startup: harness.startup }, { documentId: 'child' }]])
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })
})

it.each([true, false])('requires lookup text inside the child Readability area (eligible: %s)', async hasLookupText => {
  const harness = await selectedStartupHarness(() => loadContentScript({}))
  const article = genericFrame(harness)
  mockTopSelector = '#missing'
  const story = article.textContent!.repeat(12)
  const exclusion = hasLookupText ? '' : 'data-testid="markdown-code-block"'
  harness.child.head.innerHTML = '<script type="application/ld+json">{"@type":"NewsArticle"}</script>'
  harness.child.body.innerHTML = `
    <div class="story-body"><p ${exclusion}>${story}</p></div>
    <div class="site-footer">More stories from this publisher.</div>
  `
  const send = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation((tab, message, options) => {
    // The child listener shares the live top page in this harness.
    if (message.action === 'startSelectedChild') mockTopSelector = undefined
    return send(tab, message, options)
  })
  releaseChoice()

  const running = popupAction(harness).complete()
  void harness.processing.promise.then(resume => resume({ access: 'anonymous' }))
  const outcome = await running

  const starts = harness.relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild')
  if (hasLookupText) {
    expect(outcome).toMatchObject({ kind: 'success' })
    expect(starts).toEqual([[7, { action: 'startSelectedChild', startup: harness.startup }, { documentId: 'child' }]])
  } else {
    expect(outcome).toMatchObject({ kind: 'failure', response: { reason: 'no-article-node' } })
    expect(starts).toHaveLength(0)
  }
})

it('cancels a superseded popup while it is still checking child eligibility', async () => {
  const harness = await selectedStartupHarness(() => loadContentScript({}))
  const article = genericFrame(harness)
  article.remove()
  harness.child.head.innerHTML = '<script type="application/ld+json">{"@type":"Article"}</script>'
  harness.child.body.innerHTML = `<div><p>${article.textContent!.repeat(12)}</p></div>`
  const eligibilityStarted = deferred<void>()
  const releaseEligibility = deferred<void>()
  mockBeforeReadability = () => {
    eligibilityStarted.resolve()
    return releaseEligibility.promise
  }
  releaseChoice()
  const running = popupAction(harness).complete()
  void harness.processing.promise.then(resume => resume({ access: 'anonymous' }))
  await expect(Promise.race([eligibilityStarted.promise, running])).resolves.toBeUndefined()

  const winner = popupAction(harness)
  await winner.discovery
  const badgeCalls = harness.badge.mock.calls.length
  releaseEligibility.resolve()
  await running
  expect(harness.relays.mock.calls.some(([, message]) => message.action === 'startSelectedChild')).toBe(false)
  expect(harness.badge.mock.calls).toHaveLength(badgeCalls)
  const activation = harness.relays.mock.calls.find(([, message]) => message.action === 'activateLearningMode')![1]
  await expect(harness.top({ action: 'validateEnxRun', activationId: activation.activationId }))
    .resolves.toEqual({ currentness: 'superseded' })
  document.body.append(article)
  await expect(winner.complete()).resolves.toMatchObject({ kind: 'success' })
})

it.each(['adapter readiness', 'saved article choice'])('gives the top document precedence after %s', async wait => {
  const harness = await selectedStartupHarness(() => loadContentScript({}))
  const article = genericFrame(harness)
  article.id = 'top-article'
  mockTopSelector = wait === 'adapter readiness' ? '#top-article' : '#automatic'
  if (wait === 'adapter readiness') {
    mockTopReady = mockTopSelector
    article.append(' The reading column arrived after the popup opened.')
    article.remove()
    releaseChoice()
  }
  const running = popupAction(harness).complete()
  void harness.processing.promise.then(resume => resume({ access: 'anonymous' }))
  await settle()
  if (wait === 'adapter readiness') document.body.append(article)
  else releaseChoice({ [`articleChoice:${location.hostname}`]: '#top-article' })
  await expect(running).resolves.toMatchObject({ kind: 'success' })
  expect(harness.relays.mock.calls.some(([, message]) => message.action === 'startSelectedChild')).toBe(false)
  expect(harness.iframe.getBoundingClientRect).not.toHaveBeenCalled()
})

it('preserves a top-level lookup failure without checking the child', async () => {
  const harness = await selectedStartupHarness(() => loadContentScript({}))
  genericFrame(harness)
  const runtime = jest.mocked(chrome.runtime.sendMessage)
  const send = runtime.getMockImplementation()!
  runtime.mockImplementation((...args) => args[0].type === 'getReviewWords'
    ? args[1]({ success: false, error: 'lookup unavailable' })
    : send(...args))
  releaseChoice()
  const running = popupAction(harness).complete()
  const resume = await harness.processing.promise
  resume({ access: 'signed-in' })
  await expect(running).resolves.toMatchObject({ kind: 'failure', response: { reason: 'lookup-failed' } })
  expect(harness.iframe.getBoundingClientRect).not.toHaveBeenCalled()
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '!' })
})

async function readySelectedSession(loadPage = load) {
  const harness = await selectedStartupHarness(loadPage)
  const action = popupAction(harness)
  releaseChoice()
  const running = action.complete()
  const resume = await harness.processing.promise
  resume({ access: 'anonymous' })
  await expect(running).resolves.toMatchObject({ kind: 'success' })
  await action.invalidate()
  await harness.restartWorker()
  return harness
}

const escapeArticlePicker = () =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))

const authorityChanges = () => sent.filter(message => message.type === 'explanationLanguageAuthorityChanged')
const readCurrentLanguage = (top: Send) => top({ action: 'getCurrentExplanationLanguage' })

function stageFirstSignIn(harness: Awaited<ReturnType<typeof selectedStartupHarness>>, owner?: null) {
  jest.mocked(chrome.storage.session.get).mockResolvedValue({
    'enx-account-session-owner': owner,
    'enx-anonymous-reader': true,
    'enx-signin-return': { originTabId: 7, originWindowId: 1, loginTabId: 8, createdAt: Date.now() },
  })
  harness.setAccess('signed-in')
}

function holdChildReply(harness: Awaited<ReturnType<typeof selectedStartupHarness>>) {
  const completed = deferred<unknown>()
  const reply = deferred<unknown>()
  const deliver = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation(async (...args) => {
    const answer = await deliver(...args)
    if (args[1].action !== 'startSelectedChild') return answer
    completed.resolve(answer)
    return reply.promise
  })
  return { completed, reply }
}

it.each([
  ['rate-limited', { status: 'error', reason: 'rate-limited' }, '!'],
  ['no-article-node', { status: 'off' }, ''],
])('publishes the status of a current signed-in restart that returns %s', async (reason, status, badge) => {
  const harness = await readySelectedSession()
  const { completed, reply } = holdChildReply(harness)
  stageFirstSignIn(harness)
  await harness.worker.auth.emitSessionChange()
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '…' })
  await expect(completed.promise).resolves.toMatchObject({ ok: true, access: 'signed-in' })
  reply.resolve({ ok: false, reason })
  await settle()
  await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({ status })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: badge })
})

it.each([null, undefined])('restarts a ready anonymous child on first sign-in from owner %p', async owner => {
  const harness = await readySelectedSession()
  const original = harness.startup
  const resume = deferred<void>()
  const restarted = deferred<unknown>()
  const deliver = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation(async (...args) => {
    if (args[1].action !== 'startSelectedChild') return deliver(...args)
    await resume.promise
    const reply = await deliver(...args)
    restarted.resolve(reply)
    return reply
  })

  await settle()
  stageFirstSignIn(harness, owner)
  await harness.restartWorker()
  harness.useWorkerAccess()
  const site = 'https://www.infoq.com'
  jest.mocked(chrome.permissions.getAll).mockResolvedValue({ origins: [site + '/*'] })
  jest.mocked(chrome.tabs.get).mockResolvedValue({ url: site + '/article' } as chrome.tabs.Tab)
  const returned = new Promise(resolve =>
    harness.worker.external({ type: 'enx:signed-in' }, { origin: 'http://localhost:3000' }, resolve)
  )
  await expect(returned).resolves.toEqual({ ok: true, returned: true })
  const notices = harness.relays.mock.calls
    .filter(([, message, target]) => target?.frameId === 0 &&
      ['accountChanged', 'firstSignIn'].includes(message.action))
    .map(([, message]) => message.action)
  expect(notices).toEqual(owner === null ? ['accountChanged', 'firstSignIn'] : ['firstSignIn'])
  await expect(harness.top({ action: 'getLearningModeStatus' }))
    .resolves.toEqual({ status: { status: 'processing' } })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '…' })
  expect(harness.relays).toHaveBeenCalledWith(7, { action: 'getLearningModeStatus' }, { frameId: 0 })
  expect(harness.relays.mock.calls.some(([, message]) => message.action === 'autoEnableOnSignInReturn')).toBe(false)
  const starts = harness.relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild')
  expect(starts).toHaveLength(2)
  const [, { startup }, target] = starts[1]
  expect(target).toEqual({ documentId: 'child' })
  expect(startup.generation).toBeGreaterThan(original.generation)
  const authorize = (sender = harness.childSender, candidate = startup) =>
    harness.request({ type: 'authorizeSelectedChild', startup: candidate }, sender)
  await expect(authorize(harness.childSender, original)).resolves.toEqual({ allowed: false })
  await expect(authorize({ ...harness.childSender, documentId: 'wrong' })).resolves.toEqual({ allowed: false })
  resume.resolve()
  await expect(restarted.promise).resolves.toMatchObject({ ok: true, access: 'signed-in' })
  await settle()
  await expect(harness.top({ action: 'getLearningModeStatus' }))
    .resolves.toEqual({ status: { status: 'ready' } })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })
  expect(sent.filter(({ type }) => type === 'getReviewWords')).toHaveLength(1)
})

describe.each([null, undefined])('first sign-in from owner %p', owner => {
  it.each(['pending', 'inactive'])('leaves the %s anonymous child off', async phase => {
    const harness = await selectedStartupHarness(() => loadContentScript({}))
    releaseChoice()
    const running = popupAction(harness).complete()
    const resume = await harness.processing.promise
    if (phase === 'inactive') {
      resume({ access: 'anonymous' })
      await running
      await expect(harness.top({ action: 'chooseArticle' })).resolves.toMatchObject({ success: true })
    }
    stageFirstSignIn(harness, owner)
    await harness.restartWorker()
    await harness.worker.auth.emitSessionChange()
    escapeArticlePicker()
    await settle()
    if (phase === 'pending') {
      resume({ access: 'anonymous' })
      await running
    }
    await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({ status: { status: 'off' } })
    expect(harness.relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild')).toHaveLength(1)
    expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '' })
  })
})

describe.each(['pending', 'ready'])('a %s selected child', phase => {
  it.each([
    ['expired', { status: 'error', reason: 'session-expired' }, '!'],
    ['lost', { status: 'off' }, ''],
    ['signed-out', { status: 'off' }, ''],
    ['switched', { status: 'off' }, ''],
  ])('cleans up on worker account invalidation (%s)', async (cause, status, badge) => {
    const harness = await selectedStartupHarness()
    releaseChoice()
    const running = popupAction(harness).complete()
    const resume = await harness.processing.promise
    if (phase === 'ready') {
      resume({ access: 'signed-in' })
      await expect(running).resolves.toMatchObject({ kind: 'success' })
      showAllObserved()
      await clickWord(document.querySelector('article p')!, 'fox')
      expect(document.querySelector('#enx-anchored-overlay')).not.toBeNull()
    }
    const childNotification = deferred<void>()
    harness.delayChildNotification(childNotification.promise)
    const { auth } = harness.worker
    jest.mocked(chrome.storage.session.get).mockResolvedValue({
      'enx-account-session-owner': cause === 'expired' ? undefined : 'reader',
    })
    const absent = {
      ...auth.fakeSession(null),
      hasSession: () => false,
      classifySession: async () => 'absent' as const,
    }
    harness.setAccess(cause === 'switched' ? 'signed-in' : 'signed-out')
    if (cause === 'expired') {
      jest.mocked(chrome.storage.local.get).mockResolvedValue({ 'enx-ever-signed-in': true })
      await harness.restartWorker(true)
      await expect(harness.request({ type: 'validateSession' }, {})).resolves.toMatchObject({ sessionExpired: true })
    } else if (cause === 'signed-out') {
      await harness.request({ type: 'accountSignedOut' }, {})
    } else {
      auth.createClient.mockResolvedValue(cause === 'lost' ? absent : auth.fakeSession('another-reader'))
      await auth.emitSessionChange()
    }
    await settle()
    const overlay = () => document.querySelector('#enx-anchored-overlay')
    if (phase === 'ready' && (cause === 'expired' || cause === 'lost')) {
      expect(overlay()?.shadowRoot?.querySelector('[data-testid="word-popover-signed-out-sign-in"]')).toBeTruthy()
    } else {
      expect(overlay()).toBeNull()
    }
    childNotification.resolve()
    if (phase === 'pending') {
      resume({ access: 'signed-in' })
      await running
    }
    await settle()
    await expect(harness.sendFrame({ action: 'getPageInfo' })).resolves.toMatchObject({ isEnxEnabled: false })
    expect(CSS.highlights.size).toBe(0)
    await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({ status })
    expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: badge })
  })
})

it.each(['complete', 'stop', 'enable'])('waits for the same child on Escape and honors the winning action (%s)', async winner => {
  const harness = await readySelectedSession(() => loadContentScript({}))
  const previous = harness.startup
  const reply = deferred<void>()
  const started = deferred<unknown>()
  const send = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation(async (...args) => {
    const result = await send(...args)
    if (args[1].action === 'startSelectedChild') {
      started.resolve(result)
      await reply.promise
    }
    return result
  })
  const beforePicker = authorityChanges().length
  await expect(harness.top({ action: 'chooseArticle' })).resolves.toMatchObject({ success: true })
  await settle()
  expect(authorityChanges()).toHaveLength(beforePicker + 1)
  await expect(readCurrentLanguage(harness.top)).resolves.toEqual({ switchEnabled: true })
  expect(harness.relays).toHaveBeenCalledWith(7, {
    action: 'cancelSelectedChild', startup: previous,
  }, { documentId: 'child' })
  harness.badge.mockClear()
  escapeArticlePicker()
  await settle()
  const restarts = harness.relays.mock.calls.filter(([, message]) =>
    message.action === 'startSelectedChild').slice(1)
  expect(restarts).toEqual([[7, {
    action: 'startSelectedChild', startup: {
      generation: harness.startup.generation,
      activationId: previous.activationId,
      topDocumentId: previous.topDocumentId,
    },
  }, { documentId: 'child' }]])
  await expect(started.promise).resolves.toMatchObject({ ok: true })
  expect(harness.startup.generation).toBeGreaterThan(previous.generation)
  await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toMatchObject({
    status: { status: 'off' },
  })
  expect(harness.badge).not.toHaveBeenCalled()
  expect(authorityChanges()).toHaveLength(beforePicker + 1)
  if (winner !== 'complete') {
    await harness.top({ action: winner === 'stop' ? 'enxStop' : 'enxRun' })
    await settle()
    harness.badge.mockClear()
  }
  reply.resolve()
  await settle()
  expect(authorityChanges()).toHaveLength(beforePicker + (winner === 'complete' ? 2 : 1))
  if (winner === 'complete') {
    await expect(readCurrentLanguage(harness.top)).resolves.toMatchObject({ documentId: 'child' })
  }
  await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toMatchObject({
    status: { status: winner === 'stop' ? 'off' : 'ready' },
  })
  expect(harness.badge.mock.calls).toEqual(winner === 'complete' ? [[{ tabId: 7, text: '✓' }]] : [])
})

it.each(['replacement', 'hidden', 'removal', 'navigation', 'deselection'])(
  'leaves learning mode off on Escape after picker target loss (%s)', async loss => {
    const { top, iframe, relays } = await readySelectedSession(() => loadContentScript({}))
    await top({ action: 'chooseArticle' })
    const resolve = jest.mocked(mockResolveSelected!)
    if (loss === 'replacement') {
      const replacement = iframe.cloneNode() as HTMLIFrameElement
      iframe.replaceWith(replacement)
      resolve.mockReturnValue({ eligible: true, selection: { iframe: replacement, document: replacement.contentDocument! } })
    } else if (loss === 'hidden') {
      iframe.hidden = true
      await flush()
      iframe.hidden = false
    } else if (loss === 'removal') {
      iframe.remove()
    } else if (loss === 'navigation') {
      Object.defineProperty(iframe, 'contentDocument', { value: document.implementation.createHTMLDocument() })
      iframe.dispatchEvent(new Event('load'))
    } else {
      resolve.mockReturnValue({ eligible: true, selection: null })
    }
    escapeArticlePicker()
    await settle()
    expect(relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild')).toHaveLength(1)
    await expect(top({ action: 'getLearningModeStatus' })).resolves.toMatchObject({ status: { status: 'off' } })
  }
)

it('keeps the selected child ready across a same-document parent navigation', async () => {
  const harness = await readySelectedSession()
  const owner = (globalThis as ActivationDocumentScope).enxActivationOwner!
  const generation = owner().generation
  const destination = new URL('#next', window.location.href)
  for (const listener of navigation.listeners) {
    listener({ destination: { url: destination.href, sameDocument: true }, hashChange: true } as NavigateEvent)
  }
  await settle()

  await expect(popupAction(harness, 'observe').status()).resolves.toEqual({ status: 'ready' })
  expect(owner().generation).toBe(generation)
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })
  expect(harness.relays).not.toHaveBeenCalledWith(7, {
    action: 'cancelSelectedChild', startup: harness.startup,
  }, { documentId: 'child' })
})

it('routes language reads, choices and preference refresh through the live selected document', async () => {
  const harness = await readySelectedSession()
  expect(authorityChanges()).toHaveLength(1)
  await expect(readCurrentLanguage(harness.top)).resolves.toMatchObject({ documentId: 'child' })
  const set = (explanationLanguage: string) => harness.top({
    action: 'setCurrentExplanationLanguage', explanationLanguage,
  })
  const get = () => readCurrentLanguage(harness.top)
  const refresh = { action: 'refreshExplanationLanguagePreferences' }
  await set('en')
  await expect(get()).resolves.toMatchObject({ explanationLanguage: 'en', documentId: 'child' })
  await harness.top(refresh)
  expect(harness.relays).toHaveBeenCalledWith(7, expect.objectContaining(refresh), { documentId: 'child' })
  expect(harness.relays).toHaveBeenCalledWith(7, expect.objectContaining({
    action: 'setCurrentExplanationLanguage', explanationLanguage: 'en',
  }), { documentId: 'child' })
  jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
  await expect(get()).resolves.toEqual({ switchEnabled: true })
  await set('zh-Hans')
  await expect(get()).resolves.toMatchObject({ explanationLanguage: 'zh-Hans' })
})

it('returns undefined for a stale startup on language requests and leaves the child unchanged', async () => {
  const harness = await readySelectedSession()
  await harness.top({ action: 'setCurrentExplanationLanguage', explanationLanguage: 'en' })
  await expect(readCurrentLanguage(harness.top)).resolves.toMatchObject({
    explanationLanguage: 'en',
    documentId: 'child',
  })

  const stale = { ...harness.startup, generation: harness.startup.generation - 1 }
  await expect(
    harness.sendFrame({ action: 'getCurrentExplanationLanguage', startup: stale })
  ).resolves.toBeUndefined()
  await expect(
    harness.sendFrame({
      action: 'setCurrentExplanationLanguage',
      explanationLanguage: 'zh-Hans',
      startup: stale,
    })
  ).resolves.toBeUndefined()
  await expect(
    harness.sendFrame({
      action: 'refreshExplanationLanguagePreferences',
      startup: stale,
    })
  ).resolves.toBeUndefined()

  await expect(readCurrentLanguage(harness.top)).resolves.toMatchObject({
    explanationLanguage: 'en',
    documentId: 'child',
  })
})

it('returns off on the first popup read of a lost child without waiting for its stop', async () => {
  const harness = await readySelectedSession()
  const observer = popupAction(harness, 'observe')
  await observer.discovery
  const send = harness.relays.getMockImplementation()!
  const childStop = deferred<void>()
  harness.relays.mockImplementation((...args) => args[1].action === 'cancelSelectedChild'
    ? childStop.promise.then(() => { throw new Error('Receiving end does not exist') })
    : send(...args))
  // The resolver changes between capture and read without emitting a DOM signal.
  jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
  const beforeLoss = authorityChanges().length
  await expect(observer.status()).resolves.toEqual({ status: 'off' })
  await settle()
  expect(authorityChanges()).toHaveLength(beforeLoss + 1)
  await expect(readCurrentLanguage(harness.top)).resolves.toEqual({ switchEnabled: true })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '' })
  expect(harness.relays).toHaveBeenCalledWith(7, {
    action: 'cancelSelectedChild', startup: harness.startup,
  }, { documentId: 'child' })
  childStop.resolve()
})

it('drops a delayed off status reply after a newer activation', async () => {
  const harness = await readySelectedSession()
  const observer = popupAction(harness, 'observe')
  await observer.discovery
  const sent = deferred<unknown>()
  const deliver = deferred<void>()
  const send = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation(async (...args) => {
    const response = await send(...args)
    if (args[1].action === 'getLearningModeStatus') {
      sent.resolve(response)
      await deliver.promise
    }
    return response
  })
  jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
  const status = observer.status()
  const reply = await sent.promise
  // Re-enable within frame 0 without a competing worker capture.
  await expect(harness.top({ action: 'enxRun' })).resolves.toMatchObject({ success: true })
  deliver.resolve()
  await expect(status).resolves.toBeUndefined()
  expect(reply).toMatchObject({ status: { status: 'off' } })
})

it('rejects a target-loss badge clear from another document or after reactivation', async () => {
  const harness = await readySelectedSession()
  const runtime = jest.mocked(chrome.runtime.sendMessage)
  const dispatch = runtime.getMockImplementation()!
  const held = deferred<unknown>()
  runtime.mockImplementation((...args) => {
    const [message] = args
    if (message.type === 'learningModeStatus' && message.status.status === 'off') {
      held.resolve(message)
      return
    }
    return dispatch(...args)
  })
  jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
  window.dispatchEvent(new Event('resize'))
  const report = await held.promise
  const sender = { ...harness.childSender, frameId: 0, documentId: 'top' }
  const wrongDocument = await harness.request(report, { ...sender, documentId: 'old-top' })
  const probes = jest.mocked(chrome.scripting.executeScript)
  const probe = probes.getMockImplementation()!
  const observed = deferred<void>()
  const deliver = deferred<void>()
  probes.mockImplementationOnce(async (...args) => {
    const snapshot = await probe(...args)
    observed.resolve()
    await deliver.promise
    return snapshot
  })
  const publishing = harness.request(report, sender)
  await observed.promise
  await harness.top({ action: 'enxRun' })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })
  deliver.resolve()
  await expect(publishing).resolves.toEqual({ success: false })
  await harness.request(report, sender)
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })
  expect(wrongDocument).toMatchObject({ success: false })
})

it.each([
  ['pending', 'deselection'], ['pending', 'resize'], ['active', 'deselection'],
  ['active', 'resize'], ['active', 'removal'], ['active', 'navigation'],
  ['active', 'replacement'], ['active', 'hidden ancestor'],
  ['restarting', 'deselection'], ['restarting', 'hidden ancestor'], ['restarting', 'removal'],
  ['restarting', 'navigation'], ['restarting', 'replacement'], ['restarting', 'enxStop'],
  ['restarting', 'enxRun'],
])(
  'clears a selected session during the %s phase on %s without reading status', async (phase, loss) => {
    const harness = await selectedStartupHarness()
    const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, harness.sendActivation)
    releaseChoice()
    const running = action.complete()
    const resume = await harness.processing.promise
    const pending = phase === 'pending'
    if (!pending) {
      resume({ access: 'anonymous' })
      await expect(running).resolves.toMatchObject({ kind: 'success' })
    }
    await action.invalidate()
    await harness.restartWorker()
    const restart = phase === 'restarting' ? holdChildReply(harness) : undefined
    if (restart) {
      stageFirstSignIn(harness, null)
      await harness.restartWorker()
      await harness.worker.auth.emitSessionChange()
      expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '…' })
      await expect(restart.completed.promise).resolves.toMatchObject({ ok: true, access: 'signed-in' })
    }
    const owner = (globalThis as ActivationDocumentScope).enxActivationOwner!
    const before = owner().generation
    const { iframe } = harness
    if (loss === 'enxStop' || loss === 'enxRun') {
      await harness.top({ action: loss })
    } else if (loss === 'resize') {
      // Inject the visibility observation behind Chrome's layout API.
      Object.defineProperty(iframe, 'checkVisibility', { value: () => false })
      window.dispatchEvent(new Event('resize'))
    } else if (loss === 'navigation') {
      Object.defineProperty(iframe, 'contentDocument', { value: document.implementation.createHTMLDocument() })
      iframe.dispatchEvent(new Event('load'))
    } else if (loss === 'replacement') {
      const replacement = iframe.cloneNode() as HTMLIFrameElement
      iframe.replaceWith(replacement)
      mockResolveSelected = () => ({ eligible: true, selection: { iframe: replacement, document: replacement.contentDocument! } })
    } else if (loss === 'removal') {
      iframe.remove()
    } else if (loss === 'hidden ancestor') {
      iframe.parentElement!.hidden = true
    } else {
      jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
      document.body.setAttribute('data-selected-mail', 'next')
    }
    await settle()
    const after = owner().generation
    const badgeOnLoss = harness.badge.mock.lastCall
    const messagesOnLoss = [...harness.relays.mock.calls]
    if (pending) {
      resume({ access: 'anonymous' })
      await expect(running).resolves.toMatchObject({ eligibility: 'none' })
      expect(harness.badge).not.toHaveBeenCalledWith({ tabId: 7, text: '✓' })
    }
    if (restart) {
      await expect(harness.request({
        type: 'authorizeSelectedChild', startup: harness.startup, processing: true,
      }, harness.childSender)).resolves.toEqual({ allowed: false })
      restart.reply.resolve(await restart.completed.promise)
      await settle()
      expect(harness.badge.mock.lastCall).toBe(badgeOnLoss)
      const status = loss === 'enxRun' ? 'ready' : 'off'
      await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({ status: { status } })
      expect(harness.relays.mock.calls.filter(([, message]) => message.action === 'startSelectedChild')).toHaveLength(2)
    }
    expect(after).toBeGreaterThan(before)
    expect(badgeOnLoss).toEqual([{ tabId: 7, text: loss === 'enxRun' ? '✓' : '' }])
    expect(messagesOnLoss).toContainEqual([7, {
      action: 'cancelSelectedChild', startup: harness.startup,
    }, { documentId: 'child' }])
  }
)

it.each([
  ['closed', 'popup'], ['open', 'popup'], ['on another tab', 'shortcut'],
])('publishes the selected run badge with the popup %s and clears it on %s stop', async (popup, stop) => {
  const harness = await selectedStartupHarness()
  const action = popupAction(harness)
  releaseChoice()
  const running = action.complete()
  const resume = await harness.processing.promise
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '…' })
  if (popup === 'closed') await action.invalidate()
  if (popup === 'on another tab') harness.worker.tabActivated({ tabId: 8, windowId: 1 })
  resume({ access: 'anonymous' })
  await expect(running).resolves.toMatchObject({ kind: 'success', eligibility: popup === 'open' ? 'document' : 'none' })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '✓' })

  if (stop === 'shortcut') {
    await harness.restartWorker()
    await harness.worker.command(TOGGLE_LEARNING_MODE_COMMAND, { id: 7 } as chrome.tabs.Tab)
  } else {
    await expect(popupAction(harness, 'observe').stop()).resolves.toEqual({ success: true })
  }
  expect(harness.relays).toHaveBeenCalledWith(7, expect.objectContaining({ action: 'enxStop' }), { documentId: 'top' })
  expect(harness.relays).toHaveBeenCalledWith(7, {
    action: 'cancelSelectedChild', startup: harness.startup,
  }, { documentId: 'child' })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '' })
})

it('uses the confirmed off approval to enable frame 0 when the shortcut finds a successor child', async () => {
  const harness = await readySelectedSession()
  const resolve = jest.mocked(mockResolveSelected!)
  selectFrame()
  const successor = mockResolveSelected!()
  mockResolveSelected = resolve
  const send = harness.relays.getMockImplementation()!
  harness.relays.mockClear().mockImplementation((...args) => {
    // The selection changes only once the shortcut has captured the old owner.
    if (args[1].action === 'getLearningModeStatus') resolve.mockReturnValue(successor)
    return send(...args)
  })
  await harness.worker.command(TOGGLE_LEARNING_MODE_COMMAND, { id: 7 } as chrome.tabs.Tab)
  const actions = harness.relays.mock.calls.map(([, message]) => message)
  const activation = actions.find(message => message.action === 'activateLearningMode')
  expect(activation).toBeDefined()
  expect(activation).not.toHaveProperty('selectedTopDocumentId')
  expect(actions.some(message => message.action === 'startSelectedChild')).toBe(false)
  await expect(popupAction(harness, 'observe').status()).resolves.toEqual({ status: 'ready' })
})

it('reauthorizes the exact child after worker replacement and disposes it when selection is lost', async () => {
  const harness = await selectedStartupHarness()
  const removed = jest.spyOn(document, 'removeEventListener')
  watchDocument()
  const action = captureLearningModeAction({ tabId: 7, source: 'popup' }, harness.sendActivation)
  releaseChoice()
  const running = action.complete()
  const resume = await harness.processing.promise
  expect(documentAdds()).toContain('mouseup')

  await harness.restartWorker()
  const { startup, childSender } = harness
  const authorize = (sender = childSender, candidate = startup) =>
    harness.request({ type: 'authorizeSelectedChild', startup: candidate }, sender)
  await expect(authorize()).resolves.toEqual({ allowed: true })
  await expect(authorize({ ...childSender, documentId: 'replacement' })).resolves.toEqual({ allowed: false })
  await expect(authorize({ ...childSender, frameId: 5 })).resolves.toEqual({ allowed: false })
  await expect(authorize(childSender, { ...startup, generation: startup.generation + 1 }))
    .resolves.toEqual({ allowed: false })

  jest.mocked(mockResolveSelected!).mockReturnValue({ eligible: true, selection: null })
  await expect(authorize()).resolves.toEqual({ allowed: false })
  // A rejected child disposes its own attached session even if the cancel relay cannot reach it.
  const relay = harness.relays.getMockImplementation()!
  harness.relays.mockImplementation((...args) => {
    if (args[1].action === 'cancelSelectedChild') return Promise.reject(new Error('Receiving end does not exist'))
    return relay(...args)
  })
  resume({ access: 'anonymous' })
  await expect(running).resolves.toMatchObject({
    kind: 'failure', failure: 'content', response: { reason: 'no-article-node' },
  })
  expect(removed.mock.calls.filter(([type]) => type === 'mouseup')).toHaveLength(1)
  showAllObserved()
  expect(CSS.highlights.size).toBe(0)
})

it('cancels an admitted child when a competing activation starts after the popup closes', async () => {
  const harness = await selectedStartupHarness()
  const removed = jest.spyOn(document, 'removeEventListener')
  const activate = () => captureLearningModeAction({ tabId: 7, source: 'popup' }, harness.sendActivation)
  releaseChoice()
  const action = activate()
  const running = action.complete()
  const resume = await harness.processing.promise
  await action.invalidate()
  await activate().discovery
  expect(harness.relays).toHaveBeenCalledWith(7, expect.objectContaining({
    action: 'cancelSelectedStartup',
  }), { documentId: 'top' })
  expect(harness.relays).toHaveBeenCalledWith(7, {
    action: 'cancelSelectedChild', startup: harness.startup,
  }, { documentId: 'child' })
  expect(removed.mock.calls.filter(([type]) => type === 'mouseup')).toHaveLength(1)
  resume({ access: 'anonymous' })
  await expect(running).resolves.toMatchObject({ eligibility: 'none' })
  expect(harness.badge).toHaveBeenLastCalledWith({ tabId: 7, text: '' })
})

it.each(['shortcut', 'non-popup sender'])('omits selected-document intent for the registered %s', async source => {
  const harness = await selectedStartupHarness()
  releaseChoice()
  const ordinary = source === 'shortcut'
    ? harness.worker.command(TOGGLE_LEARNING_MODE_COMMAND, { id: 7 } as chrome.tabs.Tab)
    : captureLearningModeAction({ tabId: 7, source: 'popup' }, message =>
        harness.request(message, { url: chrome.runtime.getURL('sidepanel.html') }) as Promise<ActivationReply>
      ).complete()
  const resume = await harness.processing.promise
  resume({ access: 'anonymous' })
  await ordinary

  const requests = harness.relays.mock.calls
    .map(([, message]) => message)
    .filter(message => message.action === 'activateLearningMode')
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toHaveProperty('selectedTopDocumentId')
  expect(mockResolveSelected).not.toHaveBeenCalled()
  await expect(harness.top({ action: 'getLearningModeStatus' })).resolves.toEqual({
    status: { status: 'ready' },
  })
})

it.each(['unsupported', 'permission'])('keeps ordinary startup in frame 0 (%s)', async mode => {
  mockResolveSelected = jest.fn(() => ({ eligible: mode !== 'unsupported', selection: null }))
  grantBootstrapIntent('set')
  const send = await load()
  releaseChoice()
  const { generation } = await send({ action: 'captureGrantActivation' })
  const run = await send(mode === 'permission' ? { action: 'enxRun', grantGeneration: generation } : {
    action: 'activateLearningMode',
    approval: readDocumentDiscoveryMarker('', true).activation,
    activationId: mode,
    ...(mode === 'unsupported' && { selectedTopDocumentId: 'original' }),
  })
  expect(run).toMatchObject({ success: true, currentness: 'current' })
  expect(mockResolveSelected).toHaveBeenCalledTimes(mode === 'unsupported' ? 1 : 0)
})

afterEach(() => {
  ;(chrome.runtime as { id?: string }).id = undefined
  document.dispatchEvent(new Event(STAND_DOWN_EVENT))
  ;(chrome.runtime as { id?: string }).id = LIVE_ID
  CSS.highlights.clear()
  jest.restoreAllMocks()
  delete (window as { navigation?: unknown }).navigation
})

it('installs one receiver and starts auto-enable once for overlapping injections', async () => {
  const inject = () =>
    jest.isolateModulesAsync(async () => {
      await (await import('../bootstrap')).contentReady
    })

  await inject()
  const listeners = jest.mocked(chrome.runtime.onMessage.addListener)
  const installed = listeners.mock.calls.length
  const receive = listeners.mock.lastCall![0]
  const send = (action: string) =>
    new Promise(resolve => receive({ action }, {}, resolve))
  expect(await send('enxStop')).toEqual({ success: true })
  await inject()

  expect(listeners).toHaveBeenCalledTimes(installed)
  expect(await send('getLearningModeStatus')).toEqual({
    status: { status: 'off' },
  })
  expect(
    sent.filter(message => message.type === 'shouldAutoEnable')
  ).toHaveLength(1)
})

it('commits an in-flight approval with current local evidence after worker restart', async () => {
  let worker = createLearningModeActivation()
  const approved = deferred<void>()
  const receipt = deferred<Send>()
  jest.mocked(chrome.scripting.executeScript).mockResolvedValueOnce([
    {
      frameId: 0,
      documentId: 'original',
      result: readDocumentDiscoveryMarker('', true),
    },
  ])
  jest
    .mocked(chrome.tabs.sendMessage)
    .mockImplementationOnce(async (_tab, message) => {
      approved.resolve()
      return (await receipt.promise)(message)
    })
  const enabled = captureLearningModeAction({ tabId: 7 }, message =>
    worker.handle(message)
  ).enable()
  await approved.promise
  worker = createLearningModeActivation()
  grantBootstrapIntent('set')
  const send = await load()
  releaseChoice()
  receipt.resolve(send)
  expect(await enabled).toMatchObject({ success: true, currentness: 'current' })
})

it('validates only the accepted activation by its action ID without a reply', async () => {
  grantBootstrapIntent('set')
  const send = await load()
  releaseChoice()
  const approval = readDocumentDiscoveryMarker('', true).activation
  await send({ action: 'activateLearningMode', approval, activationId: 'accepted' })
  const validate = (activationId: string, attemptId?: string) =>
    send({ action: 'validateEnxRun', activationId, attemptId })
  expect(await validate('accepted')).toEqual({ currentness: 'current' })
  expect(await validate('accepted', 'wrong-attempt')).toEqual({ currentness: 'superseded' })
  expect(await validate('other')).toEqual({ currentness: 'superseded' })
  await send({ action: 'enxRun' })
  expect(await validate('accepted')).toEqual({ currentness: 'superseded' })
})

it.each([
  ['lost reply', 'SPA navigation'],
  ['missing attempt ID', 'automatic owner'],
  ['missing attempt ID', 'article-choice owner'],
] as const)('rechecks an accepted activation with %s after %s', async (reply, change) => {
  grantBootstrapIntent('set')
  const send = change === 'article-choice owner' ? await loadContentScript({}) : await load()
  releaseChoice()
  jest.mocked(chrome.scripting.executeScript).mockImplementation(async () => [
    { frameId: 0, documentId: 'original', result: readDocumentDiscoveryMarker('', true) },
  ])
  jest.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tab, request) => {
    const response = await send(request)
    if (request.action !== 'activateLearningMode') return response
    if (reply === 'lost reply') throw new Error('The message port closed')
    const { success, completed } = response
    return { success, completed }
  })
  const worker = createLearningModeActivation()
  const action = captureLearningModeAction({ tabId: 7 }, message => worker.handle(message))
  expect(await action.complete()).toMatchObject({
    ...(reply === 'lost reply' ? { kind: 'failure', failure: 'transport' } : { kind: 'success' }),
    eligibility: 'document',
  })
  if (change === 'SPA navigation') {
    for (const listener of navigation.listeners) {
      listener({ destination: { url: '/other' }, hashChange: false } as NavigateEvent)
    }
  } else {
    const replacement = await send({ action: change === 'automatic owner'
      ? 'autoEnableOnSignInReturn'
      : 'useAutomaticArticle' })
    expect(replacement.success).toBe(true)
  }
  expect(await action.publication()).toMatchObject({ eligibility: 'none' })
})

it.each(['ordinary', 'cancelled explicit loader'])(
  'starts ordinary auto-enable only for an ordinary bundle startup (%s)',
  async startup => {
    const explicit = startup !== 'ordinary'
    if (explicit) {
      grantBootstrapIntent('set')
      grantBootstrapIntent('cancel')
    }
    autoEnable = true
    watchDocument()
    await load()
    releaseChoice()
    await settle()
    expect(documentAdds().includes('mouseup')).toBe(!explicit)
  }
)

it.each([
  'SPA round trip',
  'replacement document',
  'disable',
  'newer activation',
])('refuses previously approved learning mode changes after %s', async invalidation => {
  grantBootstrapIntent('set')
  const beforeStartup =
    invalidation === 'SPA round trip'
      ? readDocumentDiscoveryMarker('', true).activation
      : undefined
  const send = await load()
  const approval =
    beforeStartup ?? readDocumentDiscoveryMarker('', true).activation
  expect(approval).toBeDefined()
  if (invalidation === 'SPA round trip') {
    for (const url of ['/other', '/']) {
      for (const listener of navigation.listeners) {
        listener({ destination: { url }, hashChange: false } as NavigateEvent)
      }
    }
  } else if (invalidation === 'replacement document') {
    delete (globalThis as ActivationDocumentScope).enxActivationNavigation
    readDocumentDiscoveryMarker('', true)
  } else if (invalidation === 'disable') {
    await send({ action: 'enxStop' })
  } else {
    releaseChoice()
    await send({ action: 'enxRun' })
  }
  const receive = jest.mocked(chrome.runtime.onMessage.addListener).mock
    .lastCall![0]
  const reply = jest.fn()
  receive({ action: 'activateLearningMode', approval }, {}, reply)
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({
      success: false,
      currentness: 'superseded',
    })
  )
  expect(await send({ action: 'enxStop', approval })).toEqual({ success: false })
})

it('returns post-stop activation evidence with the advanced owner from enxStop', async () => {
  grantBootstrapIntent('set')
  const send = await load()
  const before = readDocumentDiscoveryMarker('', true).activation
  expect(before?.owner).toBeTruthy()

  const reply = await send({ action: 'enxStop', approval: before })
  const after = readDocumentDiscoveryMarker('', true).activation

  expect(reply).toEqual({
    success: true,
    evidence: {
      document: before!.document,
      navigation: before!.navigation,
      owner: {
        id: before!.owner!.id,
        generation: before!.owner!.generation + 1,
      },
    },
  })
  expect(reply.evidence).toEqual(after)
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

it.each(['before attach', 'during processing'])('disposes an accepted child %s and preserves the next session', async pause => {
  const parent = Object.getOwnPropertyDescriptor(window, 'parent')!
  Object.defineProperty(window, 'parent', { configurable: true, value: {} })
  try {
    const send = await load()
    watchDocument()
    const removed = jest.spyOn(document, 'removeEventListener')
    const runtime = jest.mocked(chrome.runtime.sendMessage)
    const ordinary = runtime.getMockImplementation()!
    const checking = deferred<void>()
    const processing = deferred<Callback>()
    if (pause === 'during processing') releaseChoice()
    runtime.mockImplementation((...args: Parameters<typeof ordinary>) => {
      if (pause === 'during processing' && args[0].type === 'learningAccess' &&
          processingRequests().length === 0) {
        sent.push(args[0])
        processing.resolve(args[1])
        return
      }
      if (args[0].type !== 'authorizeSelectedChild') return ordinary(...args)
      args[1]({ allowed: true })
      checking.resolve()
    })
    const startup = { topDocumentId: 'top', activationId: 'old', generation: 1 }
    const old = send({ action: 'startSelectedChild', startup })
    await checking.promise
    if (pause === 'during processing') await processing.promise
    await settle()
    await send({ action: 'cancelSelectedChild', startup })
    releaseChoice()
    if (pause === 'during processing') (await processing.promise)({ access: 'anonymous' })
    await expect(old).resolves.toMatchObject({ ok: false })
    expect(CSS.highlights.size).toBe(0)
    const alreadyAttached = pause === 'during processing' ? 1 : 0
    expect(documentAdds().filter(type => type === 'mouseup')).toHaveLength(alreadyAttached)
    expect(removed.mock.calls.filter(([type]) => type === 'mouseup')).toHaveLength(alreadyAttached)
    await expect(send({
      action: 'startSelectedChild',
      startup: { ...startup, activationId: 'winner', generation: 2 },
    })).resolves.toEqual({ ok: true, access: 'signed-in' })
    await send({ action: 'cancelSelectedChild', startup })
    showAllObserved()
    expect(documentAdds().filter(type => type === 'mouseup')).toHaveLength(alreadyAttached + 1)
    expect(CSS.highlights.size).toBeGreaterThan(0)
  } finally {
    Object.defineProperty(window, 'parent', parent)
  }
})

describe('a session whose article-choice read is still pending', () => {
  it('attaches nothing and processes nothing when stopped before the read ends', async () => {
    const send = await load()
    watchDocument()
    colorSchemeAdds = 0 // the always-on theme watcher registers at load

    const run = send({ action: 'enxRun' })
    await settle()
    await send({ action: 'enxStop' })
    releaseChoice()
    await run
    await settle()

    expect(documentAdds()).toEqual([])
    expect(colorSchemeAdds).toBe(0)
    expect(navigation.added).toBe(1) // document attempt watcher only
    expect(processingRequests()).toEqual([])
  })

  it('lets only the newer run attach and process when stopped and restarted', async () => {
    const send = await load()
    watchDocument()
    colorSchemeAdds = 0 // the always-on theme watcher registers at load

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
    expect(navigation.added).toBe(2) // document watcher and session watcher
    expect(sent.filter(m => m.type === 'getReviewWords')).toHaveLength(1)
  })
})
