import {
  getLearningModeStatusOnTab,
  isNoReceiverError,
  normalizePageActionResponse,
  retryContentReceiver,
} from '@/lib/enableLearningMode'
import {
  activationFailureFeedback,
  matchesActivationApproval,
  sameActivationEvidence,
  sameActivationNavigation,
  type ActivationEvidence,
  type ActivationMessage,
  type ActivationOrigin,
  type ActivationOutcome,
  type ActivationReply,
  type ActivationResult,
  type ActivationTarget,
  type LearningModeStopResult,
} from '@/lib/learningModeActivation'
import type { LearningModeStatus } from '@/lib/learningModeStatus'
import { sendToTab } from '@/lib/messaging'
import {
  chromeExactDocumentBrowser,
  withExplicitBootstrap,
} from './documentOperations'

interface Action {
  order: number
  tabId?: number
  windowId?: number
  documentId?: string
  approval?: ActivationEvidence
  popupDocumentId?: string
  observing: boolean
  url?: string
  discoveryDenied?: boolean
  completion?: Promise<ActivationOutcome>
}

interface TargetBinding {
  tabId: number
  windowId?: number
  invalidated: boolean
}

const cancelledOutcome: ActivationOutcome = { kind: 'cancelled' }
const transportFailure: ActivationOutcome = {
  kind: 'failure',
  failure: 'transport',
}
const injectionBlocked: ActivationOutcome = {
  kind: 'failure',
  failure: 'injection-blocked',
}

// All ordering mutations and the final dispatch run synchronously in the
// worker. Browser work may overlap, but cannot replace a newer tab entry.
export function createLearningModeActivation(
  showOnBadge?: (tabId: number, status: LearningModeStatus) => Promise<void>
) {
  const epoch = crypto.randomUUID()
  const browser = chromeExactDocumentBrowser()
  let sequence = 0
  const actions = new Map<string, Action>()
  const bindings = new Map<string, TargetBinding>()
  const tabs = new Map<number, { order: number; id?: string }>()
  const switches = new Map<number, number>()
  const unbound = new Map<Action, Promise<number | undefined>>()
  const cancelled = new Set<string>()

  const invalidateTab = (tabId: number, id?: string, order = ++sequence) => {
    const previous = tabs.get(tabId)?.id
    if (previous !== undefined) actions.delete(previous)
    for (const [key, action] of actions) {
      if (action.tabId === tabId && action.order < order) actions.delete(key)
    }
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
    // Status readers and shortcut preflight share ordering without taking over
    // a running activation.
    if (!action.observing) invalidateTab(tabId, id, order)
    return tabId
  }

  const probeTop = async (tabId: number) =>
    (await browser.probe(tabId, true, true)).find(frame => frame.frameId === 0)

  const bindActiveTab = (
    id: string,
    action: Action,
    origin: ActivationOrigin,
    onQueryError?: () => void
  ) => {
    const binding = chrome.tabs
      .query({
        active: true,
        ...(origin.windowId === undefined
          ? { lastFocusedWindow: true }
          : { windowId: origin.windowId }),
      })
      .catch(() => {
        onQueryError?.()
        return []
      })
      .then(([tab]) => {
        action.windowId = tab?.windowId ?? origin.windowId
        action.url = tab?.url
        return bindTab(id, action, tab?.id)
      })
    unbound.set(action, binding)
    return binding.finally(() => unbound.delete(action))
  }

  const bindTarget = async (
    id: string,
    origin: ActivationOrigin,
    popupDocumentId?: string
  ): Promise<ActivationTarget | undefined> => {
    if (cancelled.delete(id)) return
    const action: Action = {
      order: ++sequence,
      windowId: origin.windowId,
      popupDocumentId: origin.source === 'popup' ? popupDocumentId : undefined,
      observing: true,
    }
    actions.set(id, action)
    const tabId = await bindActiveTab(id, action, origin).finally(() =>
      actions.delete(id)
    )
    if (tabId === undefined) return
    bindings.set(id, {
      tabId,
      windowId: action.windowId,
      invalidated: false,
    })
    return {
      tabId,
      ...(action.windowId !== undefined && { windowId: action.windowId }),
    }
  }

  const capture = async (
    id: string,
    origin: ActivationOrigin,
    popupDocumentId?: string,
    observing = false
  ) => {
    if (cancelled.delete(id)) return
    if (origin.bindingId !== undefined) {
      const binding = bindings.get(origin.bindingId)
      if (
        !binding ||
        binding.tabId !== origin.tabId ||
        (!observing && binding.invalidated)
      ) {
        return
      }
    }
    const action: Action = {
      order: ++sequence,
      windowId: origin.windowId,
      documentId: origin.documentId,
      popupDocumentId: origin.source === 'popup' ? popupDocumentId : undefined,
      observing,
    }
    actions.set(id, action)
    let tabQueryFailed = false
    const tabId =
      origin.tabId === undefined
        ? await bindActiveTab(id, action, origin, () => {
            tabQueryFailed = true
          })
        : bindTab(id, action, origin.tabId)
    if (tabQueryFailed) return transportFailure
    if (tabId === undefined || actions.get(id) !== action) return
    const top = await probeTop(tabId).catch(() => {
      action.discoveryDenied = true
      return undefined
    })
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
    action.documentId = top.documentId
    action.approval = actual
    if (top.url) action.url = top.url
  }

  const whenCurrent = async <T>(
    id: string,
    action: Action,
    run: () => T,
    observe?: () => Promise<boolean>
  ): Promise<Awaited<T> | undefined> => {
    let observed = false
    while (actions.get(id) === action) {
      // A newer capture selecting its tab may be for this same tab.
      const newer = [...unbound].filter(
        ([pending]) => !pending.observing && pending.order > action.order
      )
      if (newer.length) {
        // Document evidence may change while the newer captures bind.
        observed = false
        await Promise.allSettled(newer.map(([, binding]) => binding))
      } else if (observe && !observed) {
        if (!(await observe())) return
        observed = true
      } else {
        return await run()
      }
    }
  }

  const matchesObservation = async (
    action: Action,
    expected = action.approval
  ) => {
    const { tabId, documentId } = action
    if (tabId === undefined || !documentId || !expected) return false
    const top = await probeTop(tabId).catch(() => undefined)
    return (
      top?.documentId === documentId &&
      top.activation !== undefined &&
      sameActivationEvidence(expected, top.activation)
    )
  }

  const readStatus = async (id: string, action: Action) => {
    const { tabId, documentId, approval } = action
    if (tabId === undefined || !documentId || !approval) return
    const status = await getLearningModeStatusOnTab(tabId, { documentId })
    return whenCurrent(
      id,
      action,
      () => status,
      () => matchesObservation(action)
    )
  }

  const claim = async <T>(
    id: string,
    action: Action,
    run: (tabId: number) => T
  ) => {
    const { tabId } = action
    if (tabId === undefined) return
    return whenCurrent(
      id,
      action,
      () => {
        invalidateTab(tabId, id, action.order)
        return run(tabId)
      },
      () => matchesObservation(action)
    )
  }

  const stop = (id: string, action: Action) =>
    claim(id, action, async (tabId): Promise<LearningModeStopResult | undefined> => {
      try {
        const response = await sendToTab(
          tabId,
          { action: 'enxStop', approval: action.approval },
          { documentId: action.documentId }
        )
        const confirmed =
          response?.success === true ? response.evidence : undefined
        if (
          confirmed?.owner &&
          action.approval &&
          sameActivationNavigation(action.approval, confirmed)
        ) {
          return whenCurrent(id, action, () => ({ success: true }), () =>
            matchesObservation(action, confirmed)
          )
        }
      } catch (error) {
        if (!isNoReceiverError(error)) {
          return whenCurrent(
            id,
            action,
            () => ({ success: false, error: "Couldn't turn off Catglish on this page" }),
            () => matchesObservation(action)
          )
        }
      }
    })

  const enable = async (
    id: string,
    action: Action,
    correlate: boolean
  ): Promise<ActivationOutcome> => {
    const { tabId, documentId, approval } = action
    if (tabId === undefined || !documentId || !approval) {
      return action.discoveryDenied ? injectionBlocked : cancelledOutcome
    }
    // Issuing the exact-document message is the admission point. No worker
    // check after it can revoke a message already in flight.
    const dispatch = () =>
      whenCurrent(id, action, async (): Promise<ActivationOutcome> => {
        const response = await sendToTab(
          tabId,
          {
            action: 'activateLearningMode',
            approval,
            ...(correlate && { activationId: id }),
          },
          { documentId }
        )
        if (!response) return transportFailure
        return response.success
          ? { kind: 'success', response }
          : {
              kind: 'failure',
              failure: 'content',
              response: normalizePageActionResponse(response),
            }
      })
    try {
      return (await dispatch()) ?? cancelledOutcome
    } catch (error) {
      if (!isNoReceiverError(error)) return transportFailure
    }
    const outcome = await whenCurrent(id, action, () =>
      withExplicitBootstrap(tabId, documentId, async inject => {
        if (!(await whenCurrent(id, action, inject))) return cancelledOutcome
        return retryContentReceiver<ActivationOutcome | undefined>(
          dispatch,
          () => ({
            kind: 'failure',
            failure: 'receiver-exhausted',
          })
        ).catch(() => transportFailure)
      }).catch(() => injectionBlocked)
    )
    return outcome ?? cancelledOutcome
  }

  const eligibility = async (
    id: string,
    action: Action,
    outcome: ActivationOutcome,
    popupDocumentId?: string
  ): Promise<ActivationResult['eligibility']> => {
    if (outcome.kind === 'cancelled') return 'none'
    const { tabId, documentId, approval } = action
    if (tabId === undefined || outcome.response?.currentness === 'superseded')
      return 'none'
    if (!documentId) {
      return outcome.kind === 'failure' &&
        popupDocumentId &&
        popupDocumentId === action.popupDocumentId
        ? 'popup-local'
        : 'none'
    }
    if (!approval) return 'none'
    const top = await probeTop(tabId).catch(() => undefined)
    const actual = top?.activation
    if (
      top?.documentId !== documentId ||
      !actual ||
      !sameActivationNavigation(approval, actual)
    ) {
      return 'none'
    }
    const attemptId = outcome.response?.attemptId
    if (
      outcome.kind === 'failure' &&
      outcome.failure !== 'content' &&
      attemptId === undefined &&
      matchesActivationApproval(approval, actual)
    ) {
      return 'document'
    }
    try {
      const receipt = await sendToTab(
        tabId,
        { action: 'validateEnxRun', activationId: id, attemptId },
        { documentId }
      )
      return receipt?.currentness === 'current' ? 'document' : 'none'
    } catch {
      return 'none'
    }
  }

  const matchesOtherTabInWindow = (
    target: { tabId?: number; windowId?: number },
    tabId: number,
    windowId: number
  ) =>
    target.tabId !== undefined &&
    target.tabId !== tabId &&
    (target.windowId === undefined || target.windowId === windowId)

  return {
    async observeShortcut(origin: ActivationOrigin) {
      const id = crypto.randomUUID()
      await capture(id, origin, undefined, true)
      const action = actions.get(id)
      if (action?.tabId === undefined) return
      const { tabId } = action
      let outcome: ActivationOutcome | undefined
      return {
        getStatus: () => readStatus(id, action),
        async disable() {
          const result = await stop(id, action)
          if (result?.success === false) throw new Error(result.error)
        },
        async enable() {
          outcome = await claim(id, action, () => enable(id, action, true))
          if (outcome?.kind === 'success') return outcome.response
          if (outcome?.kind === 'failure') {
            return { success: false, ...activationFailureFeedback(outcome) }
          }
        },
        async showOnBadge(_tabId: number, status: LearningModeStatus) {
          const currentOutcome = outcome
          if (!currentOutcome) {
            await claim(id, action, () => showOnBadge?.(tabId, status))
          } else {
            await whenCurrent(
              id,
              action,
              () => showOnBadge?.(tabId, status),
              async () =>
                (await eligibility(id, action, currentOutcome)) === 'document'
            )
          }
        },
        dispose: () => actions.delete(id),
      }
    },
    invalidateTab(tabId: number) {
      invalidateTab(tabId)
      for (const binding of bindings.values()) {
        if (binding.tabId === tabId) binding.invalidated = true
      }
      if (unbound.size === 0) tabs.delete(tabId)
    },
    tabActivated(tabId: number, windowId: number) {
      switches.set(windowId, ++sequence)
      for (const [id, action] of actions) {
        if (matchesOtherTabInWindow(action, tabId, windowId)) actions.delete(id)
      }
      for (const [id, binding] of bindings) {
        if (matchesOtherTabInWindow(binding, tabId, windowId)) bindings.delete(id)
      }
    },
    async handle(
      request: ActivationMessage,
      popupDocumentId?: string
    ): Promise<ActivationReply> {
      const { id, operation } = request
      if (operation === 'invalidate') {
        const removedAction = actions.delete(id)
        const removedBinding = bindings.delete(id)
        if (!removedAction && !removedBinding) cancelled.add(id)
        return {}
      }
      if (operation === 'bind') {
        const target = await bindTarget(id, request.origin, popupDocumentId)
        return target ? { epoch, target } : { identity: 'invalid' }
      }
      if (operation === 'capture' || operation === 'observe') {
        const failure = await capture(
          id, request.origin, popupDocumentId, operation === 'observe'
        )
        if (failure) return { result: { ...failure, eligibility: 'none' } }
      }
      const action = actions.get(id)
      if (
        !action ||
        (operation !== 'capture' && operation !== 'observe' &&
          (!('epoch' in request) || request.epoch !== epoch))
      ) {
        return { identity: 'invalid' }
      }
      const identity: 'verified' | 'unknown' = action.approval
        ? 'verified'
        : 'unknown'
      if (operation === 'status') return { status: await readStatus(id, action) }
      if (operation === 'stop') return { stop: await stop(id, action) }
      if (operation === 'enable') {
        const outcome = await enable(id, action, false)
        return {
          epoch,
          identity,
          response: 'response' in outcome ? outcome.response : undefined,
        }
      }
      if (operation !== 'complete' && operation !== 'publish')
        return { epoch, identity, url: action.url }
      if (operation === 'complete')
        action.completion ??= enable(id, action, true)
      const outcome = (await action.completion) ?? cancelledOutcome
      const reported =
        operation === 'publish' && request.transportFailed
          ? transportFailure
          : outcome
      let checked: ActivationResult['eligibility'] = 'none'
      const targetOutcome = outcome.kind === 'cancelled' ? reported : outcome
      const published = await whenCurrent(
        id,
        action,
        (): ActivationReply => ({
          epoch,
          identity,
          result: { ...reported, eligibility: checked },
        }),
        async () => {
          checked = await eligibility(
            id,
            action,
            targetOutcome,
            popupDocumentId
          )
          return true
        }
      )
      return published ?? { result: { ...reported, eligibility: 'none' } }
    },
  }
}
