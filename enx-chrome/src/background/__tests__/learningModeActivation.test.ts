import { captureLearningModeAction, disableCapturedLearningMode } from '@/lib/learningModeActivation'
import { deferred } from '@/test/deferred'
import { createLearningModeActivation } from '../learningModeActivation'

const execute = jest.mocked(chrome.scripting.executeScript)
const send = jest.mocked(chrome.tabs.sendMessage)
const approval = { document: 'world', navigation: 0, owner: null }
const top = { frameId: 0, documentId: 'original', result: { activation: approval } }
const origin = { tabId: 7, windowId: 2 }
type Worker = ReturnType<typeof createLearningModeActivation>
type Action = ReturnType<typeof captureLearningModeAction>

function startWorker() {
  const worker = createLearningModeActivation()
  jest.mocked(chrome.runtime.sendMessage).mockImplementation(worker.handle)
  return worker
}

beforeEach(() => {
  jest.clearAllMocks()
  execute.mockResolvedValue([top])
  send.mockResolvedValue({ success: true })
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
  ['disable', () => disableCapturedLearningMode(7)],
  ['navigation', worker => worker.invalidateTab(7)],
  ['tab switch', worker => worker.tabActivated(8, 2)],
  ['popup close and reopen', async (_worker, first) => {
    await first.invalidate()
    await captureLearningModeAction(origin).discovery
  }],
  ['worker restart', startWorker],
]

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

      const enabled = captureLearningModeAction(origin).enable()
      await started.promise
      if (expectedSends === 1) worker.invalidateTab(7)
      loader.resolve([])
      await jest.runAllTimersAsync()

      expect(await enabled).toEqual(outcome === 'ready' ? { success: true } : undefined)
      const launched = outcome !== 'invalidated before loading'
      expect(execute.mock.calls.slice(1).map(([request]) => request.target))
        .toEqual(Array(launched ? 3 : 2).fill({ tabId: 7, documentIds: ['original'] }))
      expect(send).toHaveBeenCalledTimes(expectedSends)
      expect(send).toHaveBeenLastCalledWith(
        7, { action: 'activateLearningMode', approval }, { documentId: 'original' }
      )
      expect(execute.mock.lastCall?.[0].args?.[0]).toBe(launched ? 'cancel' : 'release')
    } finally {
      jest.useRealTimers()
    }
  }
)
