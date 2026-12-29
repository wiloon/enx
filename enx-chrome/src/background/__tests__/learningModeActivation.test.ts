import {
  captureLearningModeAction,
  createPopupLearningModeTarget,
  observeLearningMode,
  type ActivationEvidence,
  type ActivationMessage,
} from '@/lib/learningModeActivation'
import {
  activationTop as top,
  approval,
  createActivationState,
} from '@/test/activationFixture'
import { deferred } from '@/test/deferred'
import { createLearningModeActivation } from '../learningModeActivation'

const execute = jest.mocked(chrome.scripting.executeScript)
const send = jest.mocked(chrome.tabs.sendMessage)
const origin = { tabId: 7, windowId: 2 }
type Worker = ReturnType<typeof createLearningModeActivation>
type Action = ReturnType<typeof captureLearningModeAction>

function startWorker() {
  const worker = createLearningModeActivation()
  jest.mocked(chrome.runtime.sendMessage).mockImplementation(request =>
    worker.handle(request, 'popup-document')
  )
  return worker
}

beforeEach(() => {
  jest.clearAllMocks()
  execute.mockResolvedValue([top])
  send.mockResolvedValue({ success: true })
})

it.each([
  ['content', 'document'],
  ['superseded content', 'none'],
  ['success without a receipt', 'none'],
  ['injection-blocked', 'document'],
  ['tab transport', 'document'],
  ['tab transport after bootstrap', 'document'],
  ['runtime transport', 'document'],
] as const)('keeps %s separate from feedback eligibility', async (scenario, eligibility) => {
  const worker = startWorker()
  const contentFailure = { success: false, reason: 'unsupported-page' }
  const attemptId = 'run'
  let failure: string | undefined
  switch (scenario) {
    case 'content':
    case 'superseded content':
      failure = 'content'
      send.mockResolvedValueOnce({
        ...contentFailure, attemptId,
        ...(scenario === 'superseded content' && { currentness: 'superseded' }),
      }).mockResolvedValue({ currentness: 'current' })
      break
    case 'success without a receipt':
      send.mockResolvedValueOnce({ success: true }).mockResolvedValue({ currentness: 'superseded' })
      break
    case 'injection-blocked':
      failure = 'injection-blocked'
      send.mockRejectedValueOnce(new Error('Receiving end does not exist'))
      execute.mockImplementation(async request => {
        if (request.target.documentIds) throw new Error('Cannot access page')
        return [top]
      })
      break
    case 'tab transport after bootstrap':
    case 'tab transport':
      if (scenario === 'tab transport after bootstrap') {
        execute.mockResolvedValueOnce([top]).mockResolvedValueOnce([{
          ...top, result: { activation: { ...approval, owner: { id: 'fresh', generation: 0 } } },
        }])
      }
      failure = 'transport'
      send.mockRejectedValueOnce(new Error('The message port closed'))
      break
    case 'runtime transport':
      failure = 'transport'
      jest.mocked(chrome.runtime.sendMessage).mockImplementation(request => {
        if (request.operation === 'complete') throw new Error('Lost worker reply')
        return worker.handle(request)
      })
      break
  }
  const action = captureLearningModeAction(origin)
  const outcome = failure ? { kind: 'failure', failure } : { kind: 'success' }
  expect(await action.complete()).toMatchObject({ ...outcome, eligibility })
  worker.invalidateTab(7)
  expect(await action.publication()).toMatchObject({ ...outcome, eligibility: 'none' })
})

it.each([
  ['popup', undefined, 'popup-local'],
  ['shortcut', undefined, 'none'],
  ['popup', 'original', 'none'],
] as const)('limits denied discovery feedback for %s with original ID %s', async (source, documentId, eligibility) => {
  startWorker()
  execute.mockRejectedValueOnce(new Error('Cannot access a chrome:// URL'))
  const action = captureLearningModeAction({ ...origin, source, documentId })
  expect(await action.complete()).toEqual({
    kind: 'failure', failure: 'injection-blocked', eligibility,
  })
  expect(send).not.toHaveBeenCalled()
})

it('cannot downgrade the browser ID when discovery has no local evidence', async () => {
  const worker = startWorker()
  execute.mockResolvedValueOnce([{ ...top, result: {} }])
  const action = captureLearningModeAction({ ...origin, source: 'popup' }, async request => {
    if (request.operation === 'complete') throw new Error('Lost worker reply')
    return worker.handle(request, 'popup-document')
  })
  expect(await action.complete()).toEqual({ kind: 'failure', failure: 'transport', eligibility: 'none' })
  expect(send).not.toHaveBeenCalled()
})

it.each(['observed navigation', 'missing browser ID', 'missing local evidence', 'different known document'])(
  'refuses a first probe after %s',
  async scenario => {
    const worker = startWorker()
    const probe = deferred<chrome.scripting.InjectionResult[]>()
    execute.mockReturnValueOnce(probe.promise)
    const documentId = scenario === 'different known document' ? 'known' : undefined
    const action = captureLearningModeAction({ ...origin, documentId })
    expect(execute).toHaveBeenCalledTimes(1)
    if (scenario === 'observed navigation') worker.invalidateTab(7)
    probe.resolve([{
      ...top,
      documentId: scenario === 'missing browser ID' ? undefined : top.documentId,
      result: scenario === 'missing local evidence' ? {} : top.result,
    }])
    expect(await action.enable()).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledTimes(1)
  }
)

const interruptions: [string, (worker: Worker, first: Action) => unknown][] = [
  ['newer activation', () => captureLearningModeAction(origin).enable()],
  ['disable', () => observeLearningMode(origin).stop()],
  ['navigation', worker => worker.invalidateTab(7)],
  ['tab switch', worker => worker.tabActivated(8, 2)],
  ['popup close and reopen', async (_worker, first) => {
    await first.invalidate()
    await captureLearningModeAction(origin).discovery
  }],
  ['worker restart', startWorker],
]

it.each(interruptions)('withdraws popup-local publication after %s', async (_name, interrupt) => {
  const worker = startWorker()
  execute.mockRejectedValueOnce(new Error('Cannot access a chrome:// URL'))
  const action = captureLearningModeAction({ ...origin, source: 'popup' })
  expect(await action.complete()).toMatchObject({ eligibility: 'popup-local' })
  await interrupt(worker, action)
  expect(await action.publication()).toEqual({
    kind: 'failure', failure: 'injection-blocked', eligibility: 'none',
  })
})

it('checks ordering again after an asynchronous run receipt', async () => {
  const worker = startWorker()
  const checking = deferred<void>()
  const receipt = deferred<{ currentness: 'current' }>()
  send.mockResolvedValueOnce({ success: true }).mockImplementationOnce(() => {
    checking.resolve()
    return receipt.promise
  })
  const action = captureLearningModeAction(origin)
  const completion = action.complete()
  await checking.promise
  worker.invalidateTab(7)
  receipt.resolve({ currentness: 'current' })
  expect(await completion).toMatchObject({ kind: 'success', eligibility: 'none' })
})

it('does not expose a popup result that arrives after its lifetime ends', async () => {
  const worker = startWorker()
  const checked = deferred<void>()
  const delivery = deferred<void>()
  execute.mockRejectedValueOnce(new Error('Cannot access a chrome:// URL'))
  const action = captureLearningModeAction({ ...origin, source: 'popup' }, async request => {
    const reply = await worker.handle(request, 'popup-document')
    if (request.operation === 'publish') {
      checked.resolve()
      await delivery.promise
    }
    return reply
  })
  expect(await action.complete()).toMatchObject({ eligibility: 'popup-local' })
  const publication = action.publication()
  await checked.promise
  await action.invalidate()
  delivery.resolve()
  expect(await publication).toMatchObject({ eligibility: 'none' })
})

it.each(interruptions)('refuses a request delayed in eligibility after %s', async (_name, interrupt) => {
  const worker = startWorker()
  const first = captureLearningModeAction(origin)
  const status = deferred<void>()
  const access = deferred<void>()
  const delayed = status.promise.then(() => access.promise).then(first.enable)
  await first.discovery
  status.resolve()
  await interrupt(worker, first)
  send.mockClear()
  access.resolve()
  expect(await delayed).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('does not let late tab discovery replace a newer action on the same tab', async () => {
  startWorker()
  const tabs = deferred<chrome.tabs.Tab[]>()
  jest.mocked(chrome.tabs.query).mockReturnValueOnce(tabs.promise)
  const first = captureLearningModeAction()
  const second = captureLearningModeAction(origin)
  tabs.resolve([{ id: 7, windowId: 2 } as chrome.tabs.Tab])
  expect(await first.currentness()).toBe('invalid')
  expect(await second.enable()).toEqual({ success: true })
  expect(send).toHaveBeenCalledTimes(1)
})

it.each([['ready', 3], ['invalidated before loading', 1], ['invalidated while loading', 1], ['exhausted', 5]])(
  'uses bounded exact-document retries when the receiver is %s',
  async (outcome, expectedSends) => {
    jest.useFakeTimers()
    try {
      const worker = startWorker()
      const loader = deferred<chrome.scripting.InjectionResult[]>()
      const started = deferred<void>()
      execute.mockImplementation(async injection => {
        const settingIntent = injection.args?.[0] === 'set'
        if (!injection.files && !(settingIntent && outcome === 'invalidated before loading')) return [top]
        started.resolve()
        return loader.promise
      })
      jest.mocked(chrome.runtime.getManifest).mockReturnValue({
        content_scripts: [{ js: ['loader.js'] }],
      } as chrome.runtime.Manifest)
      send.mockRejectedValue(new Error('Receiving end does not exist'))
      if (outcome === 'ready') {
        send.mockImplementation(async () => {
          if (send.mock.calls.length < expectedSends) throw new Error('Receiving end does not exist')
          return { success: true }
        })
      }

      const action = captureLearningModeAction(origin)
      const exhausted = outcome === 'exhausted'
      const enabled = exhausted ? action.complete() : action.enable()
      await started.promise
      if (expectedSends === 1) worker.invalidateTab(7)
      loader.resolve([])
      await jest.runAllTimersAsync()

      expect(await enabled).toEqual(exhausted
        ? { kind: 'failure', failure: 'receiver-exhausted', eligibility: 'document' }
        : outcome === 'ready' ? { success: true } : undefined)
      if (exhausted) {
        worker.invalidateTab(7)
        expect(await action.publication()).toMatchObject({ failure: 'receiver-exhausted', eligibility: 'none' })
      }
      const launched = outcome !== 'invalidated before loading'
      const bootstrap = execute.mock.calls.slice(1, exhausted ? -1 : undefined)
      expect(bootstrap.map(([request]) => request.target))
        .toEqual(Array(launched ? 3 : 2).fill({ tabId: 7, documentIds: ['original'] }))
      expect(send).toHaveBeenCalledTimes(expectedSends)
      expect(send).toHaveBeenLastCalledWith(
        7, { action: 'activateLearningMode', approval, ...(exhausted && { activationId: expect.any(String) }) }, { documentId: 'original' }
      )
      expect(bootstrap.at(-1)?.[0].args?.[0]).toBe(launched ? 'cancel' : 'release')
    } finally {
      jest.useRealTimers()
    }
  }
)

describe('stop confirmation evidence', () => {
  async function startHeldStop() {
    const state = createActivationState()
    execute.mockImplementation(async () => [state.top()])
    const stopReply = deferred<{ success: true; evidence?: ActivationEvidence }>()
    const dispatched = deferred<void>()
    send.mockImplementation(async (_tab, request) => {
      if (request.action !== 'enxStop') return { success: true }
      dispatched.resolve()
      return stopReply.promise
    })
    startWorker()

    const action = observeLearningMode(origin)
    const pending = action.stop()
    await dispatched.promise
    return { action, confirmed: state.stop(), pending, state, stopReply }
  }

  it('confirms an ordinary stop after its own content owner advance', async () => {
    const state = createActivationState()
    execute.mockImplementation(async () => [state.top()])
    send.mockImplementation(async (_tab, request) =>
      request.action === 'enxStop' ? state.stop() : { success: true }
    )
    startWorker()

    expect(await observeLearningMode(origin).stop()).toEqual({ success: true })
  })

  it.each([
    'newer content owner',
    'different content owner instance',
    'same-document navigation',
    'replacement document',
    'missing post-stop evidence',
  ] as const)(
    'suppresses a delayed stop confirmation superseded by %s while the worker slot stays current',
    async change => {
      const { action, confirmed, pending, state, stopReply } = await startHeldStop()

      if (change === 'newer content owner') state.advanceOwner()
      else if (change === 'different content owner instance') state.advanceOwner('owner-2')
      else if (change === 'same-document navigation') state.advanceNavigation()
      else if (change === 'replacement document') state.replaceDocument()

      stopReply.resolve(
        change === 'missing post-stop evidence' ? { success: true } : confirmed
      )

      expect(await pending).toBeUndefined()
      expect(await action.currentness()).toBe('verified')
    }
  )

  it('suppresses a stop confirmation when the original owner advances while waiting on a newer tab lookup', async () => {
    const { action, confirmed, pending, state, stopReply } = await startHeldStop()

    const newerTabs = deferred<chrome.tabs.Tab[]>()
    jest.mocked(chrome.tabs.query).mockReturnValueOnce(newerTabs.promise)
    const newer = captureLearningModeAction()

    stopReply.resolve(confirmed)
    await new Promise(resolve => setTimeout(resolve, 0))

    state.advanceOwner()
    newerTabs.resolve([{ id: 8, windowId: 2 } as chrome.tabs.Tab])
    await newer.discovery

    expect(await pending).toBeUndefined()
    expect(await action.currentness()).toBe('verified')
  })

  it('preserves stop failure, missing receiver, and the shared shortcut disable path', async () => {
    const state = createActivationState()
    execute.mockImplementation(async () => [state.top()])
    const worker = startWorker()

    send.mockRejectedValueOnce(new Error('The message port closed'))
    expect(await observeLearningMode(origin).stop()).toEqual({
      success: false,
      error: "Couldn't turn off Catglish on this page",
    })

    send.mockRejectedValueOnce(new Error('Receiving end does not exist'))
    expect(await observeLearningMode(origin).stop()).toBeUndefined()

    send.mockImplementationOnce(async () => state.stop())
    const shortcut = await worker.observeShortcut(origin)
    await expect(shortcut?.disable()).resolves.toBeUndefined()

    send.mockRejectedValueOnce(new Error('The message port closed'))
    const failingShortcut = await worker.observeShortcut(origin)
    await expect(failingShortcut?.disable()).rejects.toThrow(
      "Couldn't turn off Catglish on this page"
    )
  })
})

describe('publication boundaries after waiting for a newer tab lookup', () => {
  async function runAcrossNewerLookup<T>(
    mode: 'stale' | 'unchanged',
    start: () => Promise<T>
  ) {
    const state = createActivationState()
    const observed = deferred<ReturnType<typeof state.top>>()
    const probe = deferred<chrome.scripting.InjectionResult[]>()
    let probeCalls = 0
    execute.mockImplementation(async () => {
      probeCalls += 1
      if (probeCalls === 2) {
        observed.resolve(state.top())
        return probe.promise
      }
      return [state.top()]
    })
    startWorker()

    const pending = start()
    const snapshot = await observed.promise

    const newerTabs = deferred<chrome.tabs.Tab[]>()
    jest.mocked(chrome.tabs.query).mockReturnValueOnce(newerTabs.promise)
    const newer = captureLearningModeAction()

    probe.resolve([snapshot])
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    if (mode === 'stale') state.advanceOwner()
    newerTabs.resolve([{ id: 8, windowId: 2 } as chrome.tabs.Tab])
    await newer.discovery
    return pending
  }

  it.each(['stale', 'unchanged'] as const)(
    'validates status evidence again after waiting on a newer lookup (%s)',
    async mode => {
      send.mockResolvedValue({ status: { status: 'ready' } })
      const result = await runAcrossNewerLookup(mode, () =>
        observeLearningMode(origin).status()
      )
      expect(result).toEqual(mode === 'stale' ? undefined : { status: 'ready' })
    }
  )

  it.each(['stale', 'unchanged'] as const)(
    'validates completion eligibility again after waiting on a newer lookup (%s)',
    async mode => {
      send.mockRejectedValueOnce(new Error('The message port closed'))
      const result = await runAcrossNewerLookup(mode, () =>
        captureLearningModeAction({ ...origin, source: 'popup' }).complete()
      )
      expect(result).toEqual({
        kind: 'failure',
        failure: 'transport',
        eligibility: mode === 'stale' ? 'none' : 'document',
      })
    }
  )

  it('captures the top-frame probe URL when given an explicit tab ID', async () => {
    startWorker()
    execute.mockResolvedValueOnce([
      {
        ...top,
        result: { ...top.result, url: 'https://example.com/verified?token=1' },
      },
    ])

    const action = captureLearningModeAction({ ...origin, source: 'popup' })
    expect((await action.discovery)?.url).toBe(
      'https://example.com/verified?token=1'
    )
  })
})

describe('popup target binding', () => {
  it('queries the active tab once and reuses tab and window across observe and capture', async () => {
    startWorker()
    const query = jest
      .mocked(chrome.tabs.query)
      .mockResolvedValue([{ id: 7, windowId: 2 } as chrome.tabs.Tab])
    send
      .mockResolvedValueOnce({ status: { status: 'off' } })
      .mockResolvedValueOnce({ success: true })

    const target = createPopupLearningModeTarget()
    expect(await target.bound).toEqual({ tabId: 7, windowId: 2 })
    expect(await target.observe().status()).toEqual({ status: 'off' })
    expect(await target.capture().enable()).toEqual({ success: true })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it.each(['failed', 'empty', 'tab switch', 'navigation'] as const)(
    'invalidates the bound target on %s during lookup without querying again',
    async interruption => {
      const worker = startWorker()
      const lookup = deferred<chrome.tabs.Tab[]>()
      const query = jest
        .mocked(chrome.tabs.query)
        .mockReturnValueOnce(
          interruption === 'failed'
            ? lookup.promise.then(() => Promise.reject(new Error('tabs unavailable')))
            : lookup.promise
        )

      const target = createPopupLearningModeTarget()
      const waitingClick = target.capture().complete()

      if (interruption === 'tab switch') worker.tabActivated(8, 2)
      else if (interruption === 'navigation') worker.invalidateTab(7)

      if (interruption === 'empty' || interruption === 'failed') lookup.resolve([])
      else lookup.resolve([{ id: 7, windowId: 2 } as chrome.tabs.Tab])

      expect(await target.bound).toBeUndefined()
      expect(await waitingClick).toMatchObject({
        kind: 'cancelled',
        eligibility: 'none',
      })
      expect(await target.capture().complete()).toMatchObject({
        kind: 'cancelled',
        eligibility: 'none',
      })
      expect(query).toHaveBeenCalledTimes(1)
      expect(execute).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    }
  )

  it('prevents a waiting click from dispatching when invalidated before resolution', async () => {
    startWorker()
    const lookup = deferred<chrome.tabs.Tab[]>()
    jest.mocked(chrome.tabs.query).mockReturnValueOnce(lookup.promise)

    const target = createPopupLearningModeTarget()
    const waitingClick = target.capture().complete()
    await target.invalidate()
    lookup.resolve([{ id: 7, windowId: 2 } as chrome.tabs.Tab])

    expect(await target.bound).toBeUndefined()
    expect(await waitingClick).toMatchObject({
      kind: 'cancelled',
      eligibility: 'none',
    })
    expect(execute).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['tab switch', 'navigation'] as const)(
    'rejects a queued click when %s happens after bind resolves before the popup receives the reply',
    async interruption => {
      const worker = startWorker()
      const lookup = deferred<chrome.tabs.Tab[]>()
      jest.mocked(chrome.tabs.query).mockReturnValueOnce(lookup.promise)

      const bindReplyReady = deferred<void>()
      const deliverBindReply = deferred<void>()
      const delayedSend = async (message: ActivationMessage) => {
        const reply = await worker.handle(message, 'popup-document')
        if (message.operation === 'bind') {
          bindReplyReady.resolve()
          await deliverBindReply.promise
        }
        return reply
      }

      const target = createPopupLearningModeTarget(delayedSend)
      const waitingClick = target.capture().complete()

      lookup.resolve([{ id: 7, windowId: 2 } as chrome.tabs.Tab])
      await bindReplyReady.promise

      if (interruption === 'tab switch') worker.tabActivated(8, 2)
      else worker.invalidateTab(7)

      deliverBindReply.resolve()

      expect(await waitingClick).toMatchObject({
        kind: 'cancelled',
        eligibility: 'none',
      })
      expect(execute).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    }
  )
})
