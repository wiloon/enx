import { RUNTIME_ENV_GLOBAL, type RuntimeEnv } from '@/lib/runtimeEnv'
import { initSentry } from '@/lib/sentry/init'

// The root layout's <script> (RuntimeEnvScript) sets this before the page's
// scripts run; without it Sentry stays off.
initSentry(
  (window as unknown as Record<string, RuntimeEnv | undefined>)[
    RUNTIME_ENV_GLOBAL
  ] ?? {}
)
