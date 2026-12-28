import type { EnxRunResponse } from './enableLearningMode'
import { sendToBackground } from './messaging'

export interface ActivationEvidence {
  document: string
  navigation: number
  owner: { id: string; generation: number } | null
}

export interface ActivationOrigin {
  tabId?: number
  windowId?: number
  documentId?: string
  evidence?: ActivationEvidence
}

export type ActivationRequest =
  | { operation: 'capture'; origin: ActivationOrigin }
  | { operation: 'current' | 'enable' | 'invalidate'; epoch?: string }
  | { operation: 'disable'; tabId: number }

export interface ActivationReply {
  epoch?: string
  identity?: 'verified' | 'unknown' | 'invalid'
  response?: EnxRunResponse
}

export type ActivationMessage = {
  type: 'learningModeActivation'
  id: string
} & ActivationRequest

export function captureLearningModeAction(
  origin: ActivationOrigin = {},
  send = sendToBackground<ActivationMessage>
) {
  const id = crypto.randomUUID()
  const request = (payload: ActivationRequest) =>
    send({ type: 'learningModeActivation', id, ...payload })
  let closed = false
  const discovery = request({ operation: 'capture', origin }).catch(
    () => undefined
  )
  const continueWith = async (operation: 'current' | 'enable') => {
    const capture = await discovery
    if (closed || !capture?.epoch) return
    return request({ operation, epoch: capture.epoch }).catch(() => undefined)
  }
  return {
    discovery,
    currentness: async () =>
      (await continueWith('current'))?.identity ?? 'invalid',
    enable: async () => (await continueWith('enable'))?.response,
    invalidate() {
      closed = true
      return request({ operation: 'invalidate' }).catch(() => undefined)
    },
  }
}

export function disableCapturedLearningMode(
  tabId: number,
  send = sendToBackground<ActivationMessage>
) {
  return send({
    type: 'learningModeActivation',
    id: '',
    operation: 'disable',
    tabId,
  })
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
    a.document === b.document &&
    a.navigation === b.navigation &&
    a.owner?.id === b.owner?.id &&
    a.owner?.generation === b.owner?.generation
  )
}

export function matchesActivationEvidence(
  evidence: ActivationEvidence,
  scope: ActivationDocumentScope
) {
  const page = scope.enxActivationNavigation
  const owner = scope.enxActivationOwner?.()
  if (!page || !owner) return false
  return sameActivationEvidence(evidence, {
    ...page,
    owner: evidence.owner === null && owner.generation === 0 ? null : owner,
  })
}
