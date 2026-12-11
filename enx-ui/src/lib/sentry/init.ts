// The one place enx-ui starts Sentry (ADR-117). The DSN is a runtime value, so
// the same image reports in the global edition and stays silent in the China
// one. Nothing imports `@sentry/nextjs` statically: with no DSN the SDK is
// never loaded. Errors thrown before the SDK has loaded are not reported.

import type { RuntimeEnv } from '../runtimeEnv'
import { beforeBreadcrumb, beforeSend } from './enxFilter'

export type SentryEnv = Partial<
  Pick<RuntimeEnv, 'SENTRY_DSN' | 'ENX_VERSION' | 'EDITION'>
>

type Sdk = typeof import('@sentry/nextjs')
type DataCollection = NonNullable<Parameters<Sdk['init']>[0]>['dataCollection']

// Every category the SDK's DataCollection type defines, off (ADR-117
// Decision 3).
const DATA_COLLECTION: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
}

// Default integrations that record page loads, sessions or profiles.
const DROPPED_INTEGRATIONS = new Set([
  'BrowserTracing',
  'Replay',
  'ReplayCanvas',
  'BrowserProfiling',
])

// Resolves to the initialised SDK, or null when the import failed. Unset while
// disabled.
let sdk: Promise<Sdk | null> | undefined

export function initSentry(env: SentryEnv): void {
  const dsn = (env.SENTRY_DSN ?? '').trim()
  if (dsn === '' || sdk) return
  const release = (env.ENX_VERSION ?? '').trim()
  sdk = import('@sentry/nextjs').then(
    (loaded) => {
      loaded.init({
        dsn,
        ...(release !== '' && { release }),
        environment: env.EDITION === 'cn' ? 'cn' : 'global',
        // No tracesSampleRate: any value (even 0) enables spans and adds the
        // tracing integrations. No OTel setup either (ADR-117 Decision 1).
        enableOpenTelemetrySetup: false,
        dataCollection: DATA_COLLECTION,
        integrations: (defaults) =>
          defaults.filter((i) => !DROPPED_INTEGRATIONS.has(i.name)),
        beforeSend,
        beforeBreadcrumb,
      })
      return loaded
    },
    () => null
  )
}

export async function captureIfEnabled(error: unknown): Promise<void> {
  const loaded = await sdk
  loaded?.captureException(error)
}

// The enx user ID only (ADR-117 Decision 3); null clears it.
export async function setUserIfEnabled(
  user: { id: string } | null
): Promise<void> {
  const loaded = await sdk
  loaded?.setUser(user)
}

// `onRequestError` of instrumentation.ts: forwards only once the SDK is up.
export async function captureRequestErrorIfEnabled(
  ...args: Parameters<Sdk['captureRequestError']>
): Promise<void> {
  const loaded = await sdk
  loaded?.captureRequestError(...args)
}
