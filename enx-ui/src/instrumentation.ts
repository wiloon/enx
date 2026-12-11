import { serverRuntimeEnv } from '@/lib/runtimeEnv'
import { captureRequestErrorIfEnabled, initSentry } from '@/lib/sentry/init'

// Runs once per server start, in the Node.js and the edge runtime alike.
export function register() {
  initSentry(serverRuntimeEnv())
}

export const onRequestError = captureRequestErrorIfEnabled
