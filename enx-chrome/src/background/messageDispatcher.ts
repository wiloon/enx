// Typed background message registry and dispatcher built from
// `lib/messageContract.ts` (#1278, #2729).

import type {
  BackgroundExchanges,
  BackgroundMessageName,
  BackgroundResponseOf,
} from '@/lib/messageContract'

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

export const REGISTERED_BACKGROUND_MESSAGE_NAMES = [
  'getOneWord',
  'prefetchDefinitions',
  'getReviewWords',
  'markKnown',
  'recordWordLookup',
  'recordPageWordLookup',
  'getExplanationLanguage',
] as const satisfies readonly BackgroundMessageName[]

export type RegisteredBackgroundMessageName =
  (typeof REGISTERED_BACKGROUND_MESSAGE_NAMES)[number]

export type DispatchResult =
  | { handled: true; response: unknown }
  | { handled: false }

export const createBackgroundMessageDispatcher = <
  Names extends BackgroundMessageName,
  Sender = chrome.runtime.MessageSender,
>(
  registry: BackgroundMessageRegistry<Names, Sender>
) => {
  const handlers = registry as Record<
    string,
    (request: unknown, sender: Sender) => unknown
  >
  const has = (name: unknown): name is Names =>
    typeof name === 'string' &&
    Object.prototype.hasOwnProperty.call(handlers, name)

  return {
    names: Object.keys(registry) as Names[],
    has,
    dispatch(
      messageType: unknown,
      request: unknown,
      sender: Sender
    ): DispatchResult {
      if (!has(messageType)) return { handled: false }
      return {
        handled: true,
        response: handlers[messageType](request, sender),
      }
    },
  }
}
