// Typed handler registry for the content script's chrome.runtime.onMessage
// listener (#1279). Keyed by ContentExchanges so adding or changing an action
// in lib/messageContract.ts is checked at compile time.

import type {
  ContentExchanges,
  ContentMessageName,
  ContentRequest,
} from '@/lib/messageContract'

export type ContentMessageHandler<Name extends ContentMessageName> = (
  request: ContentExchanges[Name]['request']
) =>
  | ContentExchanges[Name]['response']
  | Promise<ContentExchanges[Name]['response']>

export type ContentMessageHandlers = {
  [Name in ContentMessageName]: ContentMessageHandler<Name>
}

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as { then?: unknown }).then === 'function'

export const createContentMessageListener =
  (
    handlers: ContentMessageHandlers,
    onMessage?: (request: unknown) => void
  ) =>
  (
    request: unknown,
    _sender: unknown,
    sendResponse: (response?: unknown) => void
  ): true => {
    onMessage?.(request)
    const action =
      request !== null && typeof request === 'object'
        ? (request as { action?: unknown }).action
        : undefined
    if (
      typeof action !== 'string' ||
      !Object.prototype.hasOwnProperty.call(handlers, action)
    ) {
      sendResponse({ success: false, error: 'Unknown action' })
      return true
    }
    const handler = handlers[action as ContentMessageName] as (
      message: ContentRequest
    ) => unknown
    const result = handler(request as ContentRequest)
    if (isPromiseLike(result)) {
      void result.then(sendResponse)
    } else {
      sendResponse(result)
    }
    return true
  }
