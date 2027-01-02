// Compile-time checks of the message contract, run by `pnpm typecheck`.
//
// They live here, not in a test file: tsconfig.app.json leaves test files
// out, and jest (ts-jest with isolatedModules) does not check types. Nothing
// imports this module, so none of it reaches a bundle.
//
// Each marked line must fail to compile; `@ts-expect-error` fails the build
// when it does not.

import { createBackgroundMessageDispatcher } from '@/background/messageDispatcher'
import {
  createContentMessageListener,
  type ContentMessageHandler,
  type ContentMessageHandlers,
} from '@/lib/contentMessageRouter'
import {
  sendToBackground,
  sendToBackgroundFromPage,
  sendToTab,
} from '@/lib/messaging'

export const undeclaredMessagesDoNotCompile = () => {
  // @ts-expect-error -- not a declared message
  void sendToBackground({ type: 'notAMessage' })
  // @ts-expect-error -- declared under `type`, not `action`
  void sendToBackground({ action: 'learningAccess' })
  // @ts-expect-error -- the payload is missing
  void sendToBackground({ type: 'savePage' })
  // @ts-expect-error -- the payload has the wrong shape
  void sendToBackground({ type: 'removeSavedPage', savedPageId: 7 })
  // @ts-expect-error -- a content-script action is not a background message
  void sendToBackground({ action: 'enxStop' })
  // @ts-expect-error -- a background message is not a content-script action
  void sendToTab(7, { type: 'getOneWord', word: 'cat' })
  // @ts-expect-error -- not a declared action
  void sendToTab(7, { action: 'notAnAction' })
}

export const aResponseBelongsToItsRequest = () =>
  sendToBackground({ type: 'learningAccess' }).then(reply => {
    // @ts-expect-error -- this request's response has no `success`
    void reply.success
    return reply.access
  })

export const aPageSendReplyBelongsToItsRequest = () =>
  sendToBackgroundFromPage({ type: 'learningAccess' }).then(reply => {
    if ('access' in reply) {
      // @ts-expect-error -- learningAccess reply has no `autoEnable`
      void reply.autoEnable
      return reply.access
    }
    return reply.error
  })

export const contentHandlersMustMatchTheContract = (
  handlers: ContentMessageHandlers
) => {
  // @ts-expect-error -- missing ContentExchanges keys fail to compile
  createContentMessageListener({ getPageInfo: handlers.getPageInfo })

  // @ts-expect-error -- wrong request type
  const wrongRequest: ContentMessageHandler<'getPageInfo'> = (_request: { action: 'enxStop' }) => ({
    title: '',
    url: '',
    isEnxEnabled: false,
  })

  // @ts-expect-error -- wrong reply type
  const wrongReply: ContentMessageHandler<'getPageInfo'> = () => ({ success: true })

  return [wrongRequest, wrongReply]
}

export const dispatcherEnforcesContractTypes = () => {
  createBackgroundMessageDispatcher({
    // @ts-expect-error -- BackgroundResponse requires `success`
    markKnown: async request => {
      // @ts-expect-error -- `markKnown` has no `notAField`
      void request.notAField
      return { ok: true }
    },
  })

  createBackgroundMessageDispatcher({
    getReviewWords: async () => ({ success: true }),
    // @ts-expect-error -- undeclared handler key is rejected
    notAMessage: async () => ({ success: true }),
  })
}
