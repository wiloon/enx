import type { SentryBuildOptions } from '@sentry/nextjs/config'

// Build-time options for withSentryConfig (ADR-117 Decision 1): source maps go
// to Sentry at release build, errors only, nothing inlined, nothing leaves the
// build without a token. Kept apart from next.config.ts so Jest can import it
// without Next. Every @sentry/nextjs default this build would hit is set here.
export function sentryBuildOptions(
  env: Record<string, string | undefined>
): SentryBuildOptions {
  const version = env.ENX_VERSION ?? ''
  return {
    org: 'starlabrys',
    project: 'enx-ui',
    // The SDK sends telemetry by default, even without a token.
    telemetry: false,
    // On by default; would instrument the server for performance tracing.
    buildTimeInstrumentation: false,
    sourcemaps: {
      upload: (env.SENTRY_AUTH_TOKEN ?? '') !== '',
      // Unconditional: a disabled upload removes nothing on its own, and the
      // maps must stay out of the image either way.
      delete: true,
    },
    // An omitted release.name is auto-detected, so an empty version must
    // switch the release off explicitly.
    release:
      version !== ''
        ? { name: version }
        : { create: false, finalize: false, inject: false },
  }
}
