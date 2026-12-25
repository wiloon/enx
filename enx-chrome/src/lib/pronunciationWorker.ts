import type { LearningAccess } from './learningAccess'
import {
  parsePronunciationResponse,
  type PronunciationRecordingReply,
} from './pronunciationRecording'

export const PRONUNCIATION_RECORDING_PATH = '/api/pronunciation/recording'
export const ANONYMOUS_PRONUNCIATION_RECORDING_PATH =
  '/api/anonymous/pronunciation/recording'

export interface PronunciationWorkerDeps {
  fetch: typeof fetch
  apiBaseUrl: string
  isAnonymous: () => Promise<boolean>
  learningAccessCurrent: () => Promise<LearningAccess>
  makeSignedInRequest: (
    endpoint: string,
    options: RequestInit,
    policy: { retry: boolean; gatewayRetry: boolean; current: () => boolean }
  ) => Promise<{ success: boolean; data?: unknown }>
  notifyTabStop: (tabId: number, requestId: string) => void
  notifyPanelStop: (tabId: number, requestId: string) => void
}

export interface ResolveRecordingRequest {
  word: string
  requestId: string
  tabId?: number
  fromSidePanel?: boolean
}

export interface CancelRecordingRequest {
  requestId?: string
  tabId?: number
}

export function createPronunciationWorker(deps: PronunciationWorkerDeps) {
  const byRequestId = new Map<
    string,
    { tabId?: number; controller: AbortController }
  >()
  const byTabId = new Map<number, string>()

  const release = (requestId: string, controller: AbortController) => {
    const entry = byRequestId.get(requestId)
    if (entry?.controller === controller) {
      byRequestId.delete(requestId)
      if (entry.tabId !== undefined && byTabId.get(entry.tabId) === requestId) {
        byTabId.delete(entry.tabId)
      }
    }
  }

  const abortRequest = (requestId: string) => {
    const entry = byRequestId.get(requestId)
    if (!entry) return
    byRequestId.delete(requestId)
    if (entry.tabId !== undefined && byTabId.get(entry.tabId) === requestId) {
      byTabId.delete(entry.tabId)
    }
    entry.controller.abort()
  }

  async function resolveRecording(
    req: ResolveRecordingRequest
  ): Promise<PronunciationRecordingReply> {
    const word = req.word.trim()
    const requestId = req.requestId.trim()
    if (!word || !requestId) return { status: 'unavailable' }

    const { tabId, fromSidePanel } = req
    if (tabId !== undefined) {
      const previous = byTabId.get(tabId)
      if (previous && previous !== requestId) {
        abortRequest(previous)
      }
      byTabId.set(tabId, requestId)
      if (fromSidePanel) {
        deps.notifyTabStop(tabId, requestId)
      }
      deps.notifyPanelStop(tabId, requestId)
    }

    const controller = new AbortController()
    byRequestId.set(requestId, { tabId, controller })

    try {
      if (controller.signal.aborted) return { status: 'aborted' }

      if (await deps.isAnonymous()) {
        if (controller.signal.aborted) return { status: 'aborted' }
        const response = await deps.fetch(
          `${deps.apiBaseUrl}${ANONYMOUS_PRONUNCIATION_RECORDING_PATH}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word }),
            signal: controller.signal,
          }
        )
        if (controller.signal.aborted) return { status: 'aborted' }
        if (!response.ok) return { status: 'unavailable' }
        let body: unknown
        try {
          body = await response.json()
        } catch {
          return { status: 'unavailable' }
        }
        return parsePronunciationResponse(body)
      }

      // ADR-160 Decision 2: a previously signed-in browser that signed out
      // stays signed out and never falls back to the anonymous route.
      const access = await deps.learningAccessCurrent()
      if (controller.signal.aborted) return { status: 'aborted' }
      if (access !== 'signed-in') return { status: 'unavailable' }

      const result = await deps.makeSignedInRequest(
        PRONUNCIATION_RECORDING_PATH,
        {
          method: 'POST',
          body: JSON.stringify({ word }),
          signal: controller.signal,
        },
        {
          retry: false,
          gatewayRetry: false,
          current: () => !controller.signal.aborted,
        }
      )
      if (controller.signal.aborted) return { status: 'aborted' }
      if (!result.success) return { status: 'unavailable' }
      return parsePronunciationResponse(result.data)
    } catch {
      return controller.signal.aborted
        ? { status: 'aborted' }
        : { status: 'unavailable' }
    } finally {
      release(requestId, controller)
    }
  }

  function cancelRecording(req: CancelRecordingRequest): { success: boolean } {
    if (req.requestId) {
      abortRequest(req.requestId)
      return { success: true }
    }
    if (req.tabId !== undefined) {
      const active = byTabId.get(req.tabId)
      if (active) abortRequest(active)
      return { success: true }
    }
    return { success: true }
  }

  return {
    resolveRecording,
    cancelRecording,
    activeCount: () => byRequestId.size,
  }
}
