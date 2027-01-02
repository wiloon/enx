// Typed background message registry and dispatcher built from
// `lib/messageContract.ts` (#1278, #2729).

import type {
  BackgroundExchanges,
  BackgroundMessageName,
  BackgroundResponseOf,
} from '@/lib/messageContract'
import { invokeOwnHandler, ownsMessageHandler } from '@/lib/ownMessageHandler'

export type BackgroundRequestOf<Name extends BackgroundMessageName> =
  BackgroundExchanges[Name]['request']

export type BackgroundMessageHandler<
  Name extends BackgroundMessageName,
  Sender = chrome.runtime.MessageSender,
> = (
  request: BackgroundRequestOf<Name>,
  sender: Sender
) =>
  | BackgroundResponseOf<BackgroundRequestOf<Name>>
  | Promise<BackgroundResponseOf<BackgroundRequestOf<Name>>>

export type BackgroundMessageRegistry<
  Names extends BackgroundMessageName = BackgroundMessageName,
  Sender = chrome.runtime.MessageSender,
> = {
  [Name in Names]: BackgroundMessageHandler<Name, Sender>
}

export type DispatchResult =
  { handled: true; response: unknown } | { handled: false }

export const createBackgroundMessageDispatcher = <
  Names extends BackgroundMessageName,
  Sender = chrome.runtime.MessageSender,
>(
  registry: BackgroundMessageRegistry<Names, Sender>
) => {
  const has = (name: unknown): name is Names =>
    ownsMessageHandler(registry, name)

  return {
    names: Object.freeze(Object.keys(registry)) as readonly Names[],
    has,
    dispatch(
      messageType: unknown,
      request: unknown,
      sender: Sender
    ): DispatchResult {
      const invoked = invokeOwnHandler<
        (request: unknown, sender: Sender) => unknown
      >(registry, messageType, handler => handler(request, sender))
      if (!invoked.handled) return { handled: false }
      return { handled: true, response: invoked.result }
    },
  }
}
