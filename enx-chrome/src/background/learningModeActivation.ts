import {
  disableLearningModeOnTab,
  isNoReceiverError,
  retryContentReceiver,
} from '@/lib/enableLearningMode'
import {
  sameActivationEvidence,
  type ActivationEvidence,
  type ActivationMessage,
  type ActivationOrigin,
  type ActivationReply,
} from '@/lib/learningModeActivation'
import { sendToTab } from '@/lib/messaging'
import {
  chromeExactDocumentBrowser,
  withExplicitBootstrap,
} from './documentOperations'

interface Action {
  order: number
  tabId?: number
  windowId?: number
  bound?: { documentId: string; approval: ActivationEvidence }
}

// All ordering mutations and the final dispatch run synchronously in the
// worker. Browser work may overlap, but cannot replace a newer tab entry.
export function createLearningModeActivation() {
  const epoch = crypto.randomUUID()
  const browser = chromeExactDocumentBrowser()
  let sequence = 0
  const actions = new Map<string, Action>()
  const tabs = new Map<number, { order: number; id?: string }>()
  const switches = new Map<number, number>()
  const unbound = new Map<Action, Promise<number | undefined>>()
  const cancelled = new Set<string>()

  const invalidateTab = (tabId: number, id?: string, order = ++sequence) => {
    const previous = tabs.get(tabId)?.id
    if (previous !== undefined) actions.delete(previous)
    tabs.set(tabId, { order, id })
  }

  const bindTab = (id: string, action: Action, tabId?: number) => {
    const { order, windowId } = action
    const lastSwitch =
      windowId === undefined
        ? Math.max(0, ...switches.values())
        : (switches.get(windowId) ?? 0)
    if (
      tabId === undefined ||
      lastSwitch > order ||
      actions.get(id) !== action ||
      (tabs.get(tabId)?.order ?? 0) > order
    ) {
      actions.delete(id)
      return
    }
    action.tabId = tabId
    invalidateTab(tabId, id, order)
    return tabId
  }

  const capture = async (id: string, origin: ActivationOrigin) => {
    if (cancelled.delete(id)) return
    const action: Action = { order: ++sequence, windowId: origin.windowId }
    actions.set(id, action)
    const binding =
      origin.tabId === undefined &&
      chrome.tabs
        .query({
          active: true,
          ...(origin.windowId === undefined
            ? { lastFocusedWindow: true }
            : { windowId: origin.windowId }),
        })
        .catch(() => [])
        .then(([tab]) => {
          action.windowId = tab?.windowId ?? origin.windowId
          return bindTab(id, action, tab?.id)
        })
    if (binding) unbound.set(action, binding)
    const tabId = binding
      ? await binding.finally(() => unbound.delete(action))
      : bindTab(id, action, origin.tabId)
    if (tabId === undefined || actions.get(id) !== action) return
    const top = (await browser.probe(tabId, true, true).catch(() => [])).find(
      frame => frame.frameId === 0
    )
    if (!top || actions.get(id) !== action) return
    const expected = origin.evidence
    const actual = top.activation
    if (
      (origin.documentId !== undefined &&
        origin.documentId !== top.documentId) ||
      (expected && actual && !sameActivationEvidence(expected, actual))
    ) {
      actions.delete(id)
      return
    }
    if (actual) action.bound = { documentId: top.documentId, approval: actual }
  }

  const whenCurrent = async <T>(id: string, action: Action, run: () => T) => {
    while (actions.get(id) === action) {
      // A newer capture selecting its tab may be for this same tab.
      const newer = [...unbound].filter(
        ([pending]) => pending.order > action.order
      )
      if (!newer.length) return run()
      await Promise.allSettled(newer.map(([, binding]) => binding))
    }
  }

  const enable = async (id: string, action: Action) => {
    const { tabId, bound } = action
    if (tabId === undefined || !bound) return
    const { documentId, approval } = bound
    // Issuing the exact-document message is the admission point. No worker
    // check after it can revoke a message already in flight.
    const dispatch = () =>
      whenCurrent(id, action, () =>
        sendToTab(
          tabId,
          { action: 'activateLearningMode', approval },
          { documentId }
        )
      )
    try {
      return await dispatch()
    } catch (error) {
      if (!isNoReceiverError(error)) throw error
    }
    return whenCurrent(id, action, () =>
      withExplicitBootstrap(tabId, documentId, async inject => {
        if (!(await whenCurrent(id, action, inject))) return
        return retryContentReceiver(dispatch, () => undefined)
      })
    )
  }

  return {
    invalidateTab(tabId: number) {
      invalidateTab(tabId)
      if (unbound.size === 0) tabs.delete(tabId)
    },
    tabActivated(tabId: number, windowId: number) {
      switches.set(windowId, ++sequence)
      for (const [id, action] of actions) {
        if (
          action.tabId !== undefined &&
          action.tabId !== tabId &&
          (action.windowId === undefined || action.windowId === windowId)
        ) {
          actions.delete(id)
        }
      }
    },
    async handle(request: ActivationMessage): Promise<ActivationReply> {
      const { id, operation } = request
      if (operation === 'disable') {
        invalidateTab(request.tabId)
        await disableLearningModeOnTab(request.tabId)
        return {}
      }
      if (operation === 'invalidate') {
        if (!actions.delete(id)) cancelled.add(id)
        return {}
      }
      if (operation === 'capture') await capture(id, request.origin)
      const action = actions.get(id)
      if (!action || (operation !== 'capture' && request.epoch !== epoch)) {
        return { identity: 'invalid' }
      }
      const identity = action.bound ? 'verified' : 'unknown'
      if (operation !== 'enable') return { epoch, identity }
      return { epoch, identity, response: await enable(id, action) }
    },
  }
}
