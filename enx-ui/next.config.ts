import type { NextConfig } from 'next'
import { withSentryConfig } from '@sentry/nextjs/config'
import createNextIntlPlugin from 'next-intl/plugin'
import { sentryBuildOptions } from './src/lib/sentryBuildOptions'

const nextConfig: NextConfig = {
  output: 'standalone',
  // A second dev server on the same checkout (the e2e run with a Chinese
  // deployment default) needs its own build directory.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // The standalone trace pulled in build-only tooling that the running server
  // never loads: typescript (9MB; reached via next.config.ts) and the whole
  // webpack tree (~650 files, plus terser and friends). Tracing them cost
  // build time ("Collecting build traces" ~1.5min in the homelab build) and
  // shipped ~17MB of dead weight in the image. Excluding the roots is enough:
  // nft does not follow imports out of an ignored file, so their dependency
  // trees drop out as well. scripts/smoke-runtime.sh guards the runtime side.
  // withSentryConfig is imported here too, so nft would pull in @sentry/cli
  // and the bundler plugins (build-only; @sentry/nextjs itself stays).
  outputFileTracingExcludes: {
    '*': [
      '**/node_modules/@sentry/cli/**',
      '**/node_modules/@sentry/bundler-plugins/**',
      '**/node_modules/typescript/**',
      '**/node_modules/webpack/**',
      '**/node_modules/terser/**',
      '**/node_modules/terser-webpack-plugin/**',
    ],
  },
  // `/api/*` is NOT proxied via `rewrites()`: those are evaluated at build time
  // and frozen into the image, so API_BASE_URL would be ignored at runtime.
  // The relay lives in src/proxy.ts and reads API_BASE_URL per request.
}

// next-intl's request config: which UI language and messages a page gets.
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

// Outermost: uploads source maps at release build (ADR-117).
export default withSentryConfig(
  withNextIntl(nextConfig),
  sentryBuildOptions(process.env)
)
