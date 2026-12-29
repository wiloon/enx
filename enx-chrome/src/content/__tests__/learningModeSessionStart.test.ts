// A learning-mode session starts before the saved article choice has been read
// and attaches only if it is still the active session afterwards. These tests
// hold that read open and stop or restart learning mode meanwhile.

import { createLearningModeActivation } from '@/background/learningModeActivation'
import { captureLearningModeAction } from '@/lib/learningModeActivation'
import { deferred } from '@/test/deferred'
import { readDocumentDiscoveryMarker } from '@/lib/documentDiscovery'
import { grantBootstrapIntent } from '@/lib/grantBootstrap'
import type { ActivationDocumentScope } from '@/lib/learningModeActivation'
import { STAND_DOWN_EVENT } from '@/lib/orphanStandDown'
import {
  loadContentScript,
  SPA_ORIGINS,
  type Send,
} from '@/test/contentPageDriver'
import { showAllObserved } from '@/test/fakeIntersectionObserver'

jest.mock('@/config/env')

type Message = { type?: string }
type Callback = (response: unknown) => void

const LIVE_ID = 'abcdefghijklmnopqrstuvwxyzabcdef'
const LEARNING_DOCUMENT_EVENTS = ['mouseup', 'mousedown', 'keydown']

let sent: Message[]
let releaseChoice: () => void
let autoEnable: boolean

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

const load = (): Promise<Send> => loadContentScript(SPA_ORIGINS)

let navigation: FakeNavigation
let colorSchemeAdds: number
let documentAdds: () => string[]

beforeEach(() => {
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
      } else if (message.type === 'shouldAutoEnable') {
        callback({ success: true, autoEnable })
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
