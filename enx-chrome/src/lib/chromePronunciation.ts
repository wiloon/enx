import { sendMessageToBackground } from '@/services/api'
import {
  playPronunciation,
  stopPronunciation,
  type RecordingPlayback,
} from './pronunciation'
import type {
  PronunciationRecordingReply,
  ResolvedPronunciationRecording,
} from './pronunciationRecording'

export interface ChromePronunciationPlayOptions {
  tabId?: number
  onRecording?: (recording: ResolvedPronunciationRecording) => void
  onStop?: () => void
}

export interface ChromePronunciationDeps {
  sendMessage: (message: unknown) => Promise<unknown>
  play?: typeof playPronunciation
  stop?: typeof stopPronunciation
  nextRequestId?: () => string
  audio?: (url: string) => RecordingPlayback
}

let defaultCounter = 0

function makeRequestId(): string {
  defaultCounter += 1
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `pron-${Date.now()}-${defaultCounter}`
}

export function createChromePronunciationController(
  deps: ChromePronunciationDeps
) {
  const playImpl = deps.play ?? playPronunciation
  const stopImpl = deps.stop ?? stopPronunciation
  const nextId = deps.nextRequestId ?? makeRequestId

  let activeRequestId: string | undefined
  let activeOnStop: (() => void) | undefined

  const clearOnStop = () => {
    const callback = activeOnStop
    activeOnStop = undefined
    callback?.()
  }

  function play(word: string, options?: ChromePronunciationPlayOptions): void {
    const clicked = word.trim()
    if (!clicked) return

    clearOnStop()

    const requestId = nextId()
    activeRequestId = requestId
    activeOnStop = options?.onStop

    let resolvedRecording: ResolvedPronunciationRecording | undefined

    playImpl(clicked, {
      audio: deps.audio,
      resolve: async (requestedWord, _evidence, signal) => {
        let cancelSent = false
        const sendCancel = () => {
          if (cancelSent) return
          cancelSent = true
          void deps
            .sendMessage({
              type: 'cancelPronunciation',
              requestId,
              ...(options?.tabId !== undefined ? { tabId: options.tabId } : {}),
            })
            .catch(() => {})
        }

        if (signal.aborted) {
          sendCancel()
          return null
        }
        signal.addEventListener('abort', sendCancel, { once: true })

        try {
          const reply = (await deps.sendMessage({
            type: 'getPronunciationRecording',
            word: requestedWord,
            requestId,
            ...(options?.tabId !== undefined ? { tabId: options.tabId } : {}),
          })) as PronunciationRecordingReply | undefined

          if (signal.aborted || activeRequestId !== requestId) return null
          if (reply?.status === 'aborted') {
            cancelSent = true
            signal.removeEventListener('abort', sendCancel)
            activeRequestId = undefined
            stopImpl()
            clearOnStop()
            return null
          }
          if (reply && reply.status === 'available' && reply.recording) {
            resolvedRecording = reply.recording
            return reply.recording
          }
          return null
        } catch {
          return null
        } finally {
          signal.removeEventListener('abort', sendCancel)
        }
      },
      onRecording: recording => {
        if (activeRequestId !== requestId) return
        options?.onRecording?.(
          resolvedRecording ?? (recording as ResolvedPronunciationRecording)
        )
      },
    })
  }

  function handleRemoteStop(remoteRequestId?: string): void {
    if (!remoteRequestId || remoteRequestId !== activeRequestId) return
    activeRequestId = undefined
    stopImpl()
    clearOnStop()
  }

  function stop(): void {
    activeRequestId = undefined
    stopImpl()
    clearOnStop()
  }

  return {
    play,
    handleRemoteStop,
    stop,
  }
}

const defaultController = createChromePronunciationController({
  sendMessage: message => sendMessageToBackground(message),
})

export const playChromePronunciation = defaultController.play
export const stopChromePronunciation = defaultController.stop
export const handleRemoteStopPronunciation = defaultController.handleRemoteStop
