import { createLearningModeActivation } from '@/background/learningModeActivation'
import type { ActivationMessage } from '@/lib/learningModeActivation'

export const approval = { document: 'world', navigation: 0, owner: null }
export const activationTop = {
  frameId: 0,
  documentId: 'original',
  result: { activation: approval },
}

export function popupActivationWorker() {
  const worker = createLearningModeActivation()
  jest.mocked(chrome.scripting.executeScript).mockResolvedValue([activationTop])
  return {
    worker,
    handle: (message: ActivationMessage) => worker.handle(message, 'popup-document'),
  }
}
