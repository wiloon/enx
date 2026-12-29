import { createLearningModeActivation } from '@/background/learningModeActivation'
import type {
  ActivationEvidence,
  ActivationMessage,
} from '@/lib/learningModeActivation'

export const approval: ActivationEvidence = {
  document: 'world',
  navigation: 0,
  owner: null,
}
export const activationTop = {
  frameId: 0,
  documentId: 'original',
  result: { activation: approval, url: 'https://example.com/article' },
}

export function createActivationState(
  initial: ActivationEvidence = approval,
  url = activationTop.result.url
) {
  let documentId = activationTop.documentId
  let evidence: ActivationEvidence = {
    document: initial.document,
    navigation: initial.navigation,
    owner: initial.owner ? { ...initial.owner } : null,
  }
  const snapshot = (): ActivationEvidence => ({
    document: evidence.document,
    navigation: evidence.navigation,
    owner: evidence.owner ? { ...evidence.owner } : null,
  })
  return {
    top: () => ({
      frameId: 0,
      documentId,
      result: { activation: snapshot(), url },
    }),
    advanceOwner(id = evidence.owner?.id ?? 'owner-1') {
      evidence = {
        ...evidence,
        owner: { id, generation: (evidence.owner?.generation ?? 0) + 1 },
      }
      return snapshot()
    },
    advanceNavigation() {
      evidence = { ...evidence, navigation: evidence.navigation + 1 }
      return snapshot()
    },
    replaceDocument(nextDocumentId = 'replacement', nextDocument = 'world-2') {
      documentId = nextDocumentId
      evidence = { document: nextDocument, navigation: 0, owner: null }
      return snapshot()
    },
    stop() {
      return { success: true as const, evidence: this.advanceOwner() }
    },
  }
}

export function popupActivationWorker() {
  const worker = createLearningModeActivation()
  const state = createActivationState()
  jest
    .mocked(chrome.scripting.executeScript)
    .mockReset()
    .mockImplementation(async () => [state.top()])
  return {
    worker,
    state,
    handle: (message: ActivationMessage) => worker.handle(message, 'popup-document'),
  }
}
