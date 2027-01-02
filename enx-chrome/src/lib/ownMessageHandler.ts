// Own-property lookup for extension message registries (#1278, #1279).
// Inherited names such as `toString` and `constructor` are not handlers.
// Each listener keeps its own reply timing and unknown-message fallback.

export const ownsMessageHandler = (
  handlers: object,
  name: unknown
): name is string =>
  typeof name === 'string' &&
  Object.prototype.hasOwnProperty.call(handlers, name)

export const invokeOwnHandler = <Handler>(
  handlers: object,
  name: unknown,
  call: (handler: Handler) => unknown
): { handled: true; result: unknown } | { handled: false } => {
  if (!ownsMessageHandler(handlers, name)) return { handled: false }
  return {
    handled: true,
    result: call((handlers as Record<string, Handler>)[name]),
  }
}
