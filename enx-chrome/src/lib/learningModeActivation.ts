import type { EnxRunResponse } from './enableLearningMode'
import { failureMessage, type EnableFailureReason } from './enableOutcome'
import type { LearningModeStatus } from './learningModeStatus'
import { sendToBackground } from './messaging'

export interface ActivationEvidence {
  document: string
  navigation: number
  owner: { id: string; generation: number } | null
}

export interface ActivationOrigin {
  tabId?: number
  windowId?: number
  bindingId?: string
  documentId?: string
  evidence?: ActivationEvidence
  source?: 'popup' | 'shortcut'
}

export interface ActivationTarget {
  tabId: number
  windowId?: number
}

export type ActivationRequest =
  | { operation: 'bind' | 'capture' | 'observe'; origin: ActivationOrigin }
  | {
      operation: 'current' | 'enable' | 'complete' | 'invalidate' | 'status' | 'stop'
      epoch?: string
    }
  | { operation: 'publish'; epoch: string; transportFailed?: boolean }

export interface ActivationReply {
  epoch?: string
  identity?: 'verified' | 'unknown' | 'invalid'
  target?: ActivationTarget
  response?: EnxRunResponse
  result?: ActivationResult
  status?: LearningModeStatus
  url?: string
  stop?: LearningModeStopResult
}

export type LearningModeStopResult =
  | { success: true }
  | { success: false; error: string }

export type ActivationOutcome =
  | { kind: 'success'; response: EnxRunResponse }
  | {
      kind: 'failure'
      failure:
        'content' | 'injection-blocked' | 'receiver-exhausted' | 'transport'
      response?: EnxRunResponse
    }
  | { kind: 'cancelled' }

export type ActivationResult = ActivationOutcome & {
  // A popup-local failure is only for the initiating popup. Document feedback
  // may include status, badge, completion and the existing report affordance.
  eligibility: 'document' | 'popup-local' | 'none'
}

const cancelledResult: ActivationResult = {
  kind: 'cancelled',
  eligibility: 'none',
}
const transportFailure: ActivationResult = {
  kind: 'failure',
  failure: 'transport',
  eligibility: 'none',
}

export function activationFailureFeedback(
  outcome: Extract<ActivationOutcome, { kind: 'failure' }>
) {
  const response = outcome.response
  const reason: EnableFailureReason =
    outcome.failure === 'injection-blocked' ? 'injection-blocked'
      : outcome.failure === 'content' ? (response?.reason ?? 'error') : 'error'
  return {
    reason,
    adapter: response?.adapter,
    error: response?.error || failureMessage(reason),
  }
}

export type ActivationMessage = {
  type: 'learningModeActivation'
  id: string
} & ActivationRequest

export function captureLearningModeAction(
  origin: ActivationOrigin | Promise<ActivationOrigin | undefined> = {},
  send = sendToBackground<ActivationMessage>,
  operation: 'capture' | 'observe' = 'capture'
) {
  const id = crypto.randomUUID()
  const request = async (payload: ActivationRequest) =>
    send({ type: 'learningModeActivation', id, ...payload })
  let closed = false
  let dispatched = false
  const dispatchCapture = (resolved: ActivationOrigin) => {
    dispatched = true
    return request({ operation, origin: resolved }).catch(() => undefined)
  }
  const discovery: Promise<ActivationReply | undefined> =
    origin instanceof Promise
      ? origin
          .then(resolved =>
            closed || !resolved
              ? { identity: 'invalid' as const }
              : dispatchCapture(resolved)
          )
          .catch(() => ({ identity: 'invalid' as const }))
      : dispatchCapture(origin)
  const continueWith = async (operation: 'current' | 'enable' | 'status' | 'stop') => {
    const capture = await discovery
    if (closed || !capture?.epoch) return
    return request({ operation, epoch: capture.epoch }).catch(() => undefined)
  }
  let completion: Promise<ActivationResult> | undefined
  let transportFailed = false
  const publish = async (epoch: string) => {
    const reply = await request({
      operation: 'publish',
      epoch,
      transportFailed,
    }).catch(() => undefined)
    return !reply ? transportFailure : (reply.result ?? cancelledResult)
  }
  const complete = async () => {
    const capture = await discovery
    if (closed) return cancelledResult
    if (!capture) return transportFailure
    if (!capture.epoch) return capture.result ?? cancelledResult
    const reply = await request({
      operation: 'complete',
      epoch: capture.epoch,
    }).catch(() => undefined)
    if (reply) return reply.result ?? cancelledResult
    transportFailed = true
    const recovered = await publish(capture.epoch)
    return recovered.kind === 'cancelled' ? transportFailure : recovered
  }
  const whileOpen = (result: ActivationResult): ActivationResult =>
    closed ? { ...result, eligibility: 'none' } : result
  return {
    discovery,
    currentness: async () =>
      (await continueWith('current'))?.identity ?? 'invalid',
    enable: async () => (await continueWith('enable'))?.response,
    status: async () => (await continueWith('status'))?.status,
    stop: async () => (await continueWith('stop'))?.stop,
    // Completion starts the activation once. Call publication at the point
    // where its feedback would be shown, since completion is a snapshot.
    complete: async () => whileOpen(await (completion ??= complete())),
    async publication() {
      if (!completion) return cancelledResult
      const result = await completion
      if (closed || result.eligibility === 'none') return whileOpen(result)
      const capture = await discovery
      if (closed || !capture?.epoch) return whileOpen(result)
      const fresh = await publish(capture.epoch)
      return whileOpen({
        ...result,
        eligibility:
          fresh.eligibility === result.eligibility ? fresh.eligibility : 'none',
      })
    },
    // The initiating popup calls this when its lifetime ends.
    invalidate() {
      closed = true
      if (!dispatched) return Promise.resolve(undefined)
      return request({ operation: 'invalidate' }).catch(() => undefined)
    },
  }
}

export function createPopupLearningModeTarget(
  send = sendToBackground<ActivationMessage>
) {
  const id = crypto.randomUUID()
  let closed = false
  const bound = send({
    type: 'learningModeActivation',
    id,
    operation: 'bind',
    origin: { source: 'popup' },
  })
    .then(reply => (closed ? undefined : reply?.target))
    .catch(() => undefined)

  const action = (
    operation: 'capture' | 'observe',
    origin: Omit<ActivationOrigin, 'tabId' | 'windowId' | 'bindingId'> = {}
  ) =>
    captureLearningModeAction(
      bound.then(target =>
        closed || !target
          ? undefined
          : {
              ...origin,
              ...target,
              bindingId: id,
              source: origin.source ?? 'popup',
            }
      ),
      send,
      operation
    )

  return {
    bound,
    capture: (
      origin?: Omit<ActivationOrigin, 'tabId' | 'windowId' | 'bindingId'>
    ) => action('capture', origin),
    observe: (
      origin?: Omit<ActivationOrigin, 'tabId' | 'windowId' | 'bindingId'>
    ) => action('observe', origin),
    invalidate() {
      closed = true
      return send({
        type: 'learningModeActivation',
        id,
        operation: 'invalidate',
      }).catch(() => undefined)
    },
  }
}

export type PopupLearningModeTarget = ReturnType<
  typeof createPopupLearningModeTarget
>

export function observeLearningMode(origin: ActivationOrigin = {}) {
  return captureLearningModeAction(origin, sendToBackground, 'observe')
}

export interface ActivationDocumentScope {
  enxActivationNavigation?: { document: string; navigation: number }
  enxActivationOwner?: () => NonNullable<ActivationEvidence['owner']>
}

export function sameActivationEvidence(
  a: ActivationEvidence,
  b: ActivationEvidence
) {
  return (
    sameActivationNavigation(a, b) &&
    a.owner?.id === b.owner?.id &&
    a.owner?.generation === b.owner?.generation
  )
}

type ActivationNavigation = Pick<ActivationEvidence, 'document' | 'navigation'>

export function sameActivationNavigation(
  a: ActivationNavigation,
  b: ActivationNavigation | undefined
) {
  return a.document === b?.document && a.navigation === b.navigation
}

export function readActivationEvidence(
  scope: ActivationDocumentScope
): ActivationEvidence | undefined {
  const page = scope.enxActivationNavigation
  const owner = scope.enxActivationOwner?.()
  if (!page || !owner) return undefined
  return { ...page, owner }
}

export function matchesActivationEvidence(
  evidence: ActivationEvidence,
  scope: ActivationDocumentScope
) {
  const actual = readActivationEvidence(scope)
  return actual !== undefined && matchesActivationApproval(evidence, actual)
}

export function matchesActivationApproval(
  approval: ActivationEvidence,
  actual: ActivationEvidence
) {
  // A loader can initialize the content owner before any run is accepted.
  if (!approval.owner && actual.owner?.generation === 0) {
    return sameActivationNavigation(approval, actual)
  }
  return sameActivationEvidence(approval, actual)
}
