// Typed senders for the messages in lib/messageContract.ts: a call site can
// send only a declared request and reads back that request's response type.
// Nothing here changes what goes on the wire.

import {
  EXTENSION_UPDATED_MESSAGE,
  LOOKUP_FAILED_MESSAGE,
  isExtensionContextInvalidated,
} from '@/lib/extensionContext'
import type {
  BackgroundRequest,
  BackgroundResponseOf,
  ContentRequest,
  ContentResponseOf,
} from '@/lib/messageContract'

type Runtime = Pick<typeof chrome.runtime, 'sendMessage'>
type PageRuntime = Pick<typeof chrome.runtime, 'id' | 'sendMessage' | 'lastError'>
type Tabs = Pick<typeof chrome.tabs, 'sendMessage'>

// From an extension page (popup, side panel, options). Rejects, as
// chrome.runtime.sendMessage does, when the background cannot be reached;
// each caller decides what that means for it.
export const sendToBackground = <Request extends BackgroundRequest>(
  request: Request,
  runtime: Runtime = chrome.runtime
): Promise<BackgroundResponseOf<Request>> => runtime.sendMessage(request)

// What a content script gets back when the message never reached the
// background or no answer came (lib/extensionContext.ts).
export interface PageSendFailure {
  success: false
  error: string
  extensionUpdated?: boolean
}

// A type predicate keeps `!response` from narrowing a generic response type to
// `NonNullable<T>`.
const isPresentResponse = <T>(response: T | undefined): response is T =>
  Boolean(response)

// Parameterised over an opaque `Response` so `resolve(response)` checks
// against the type parameter directly instead of expanding the indexed
// `BackgroundResponseOf<Request>` union inside the Promise executor.
const sendFromPage = <Request, Response>(
  request: Request,
  runtime: PageRuntime | undefined
): Promise<Response | PageSendFailure> => {
  const extensionUpdated: PageSendFailure = {
    success: false,
    error: EXTENSION_UPDATED_MESSAGE,
    extensionUpdated: true,
  }
  const noResponse: PageSendFailure = {
    success: false,
    error: 'No response',
  }
  const lookupFailed: PageSendFailure = {
    success: false,
    error: LOOKUP_FAILED_MESSAGE,
  }
  // An orphaned script's runtime has lost its id before any call throws.
  if (!runtime?.id) return Promise.resolve(extensionUpdated)

  return new Promise<Response | PageSendFailure>(resolve => {
    try {
      runtime.sendMessage<Request, Response | undefined>(request, response => {
        if (isPresentResponse<Response>(response)) {
          resolve(response)
          return
        }
        resolve(
          isExtensionContextInvalidated(runtime.lastError?.message)
            ? extensionUpdated
            : noResponse
        )
      })
    } catch (error) {
      resolve(
        isExtensionContextInvalidated(error) ? extensionUpdated : lookupFailed
      )
    }
  })
}

// From a content script. Never rejects: a script cut off by an extension
// update gets `extensionUpdated: true` (lib/extensionContext.ts).
export const sendToBackgroundFromPage = <Request extends BackgroundRequest>(
  request: Request,
  runtime: PageRuntime | undefined = chrome.runtime
): Promise<BackgroundResponseOf<Request> | PageSendFailure> =>
  sendFromPage<Request, BackgroundResponseOf<Request>>(request, runtime)

// To a tab's content script: every frame, or one frame with `options`.
// Rejects, as chrome.tabs.sendMessage does, when nothing in the tab listens.
export const sendToTab = <Request extends ContentRequest>(
  tabId: number,
  request: Request,
  options?: chrome.tabs.MessageSendOptions,
  tabs: Tabs = chrome.tabs
): Promise<ContentResponseOf<Request>> =>
  options === undefined
    ? tabs.sendMessage(tabId, request)
    : tabs.sendMessage(tabId, request, options)
