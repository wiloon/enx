import { resolveEdition, type Edition } from './edition'
import { SITE } from './site'
import { serverUiDefaultLanguage } from './uiDefaultLanguage'
import { normaliseUiDefaultLanguage, type UiLanguage } from './uiLanguage'

// Deployment-specific values the BROWSER needs.
//
// `NEXT_PUBLIC_*` would inline these at `next build`, which is exactly what
// makes an image environment-specific -- a homelab build could then never be
// promoted to production. Instead the server reads them per request and hands
// them to the client through a <script> in the root layout
// (providers/RuntimeEnvScript.tsx), so one image runs anywhere.
//
// Server-only values (CLERK_SECRET_KEY, API_BASE_URL) never belong here: read
// process.env directly in server components, proxy.ts or next.config.

export type RuntimeEnv = {
  ENX_EXTENSION_ID: string
  ENX_EXTENSION_WEB_STORE_URL: string
  // Stamped into the image at build time (cnb/build.sh), not set per
  // deployment: a version is per-image, so this keeps one image running
  // anywhere. Empty on a dev server.
  ENX_VERSION: string
  ENX_GIT_COMMIT: string
  ENX_BUILD_TIME: string
  // The normalised deployment default UI language, "en" or "zh" (ADR-106).
  UI_DEFAULT_LANGUAGE: UiLanguage
  // The deployment edition, "global" or "cn" (#1424).
  EDITION: Edition
}

export const RUNTIME_ENV_GLOBAL = '__ENX_ENV__'

export function serverRuntimeEnv(): RuntimeEnv {
  return {
    ENX_EXTENSION_ID: process.env.ENX_EXTENSION_ID ?? SITE.chromeExtensionId,
    ENX_EXTENSION_WEB_STORE_URL:
      process.env.ENX_EXTENSION_WEB_STORE_URL || SITE.chromeWebStoreUrl,
    ENX_VERSION: process.env.ENX_VERSION ?? '',
    ENX_GIT_COMMIT: process.env.ENX_GIT_COMMIT ?? '',
    ENX_BUILD_TIME: process.env.ENX_BUILD_TIME ?? '',
    UI_DEFAULT_LANGUAGE: serverUiDefaultLanguage(),
    EDITION: resolveEdition(process.env.EDITION),
  }
}

// The deployment default UI language, on the server and in the browser alike.
// Components pass it to the URL helpers in lib/uiLanguage.ts.
export function currentUiDefaultLanguage(): UiLanguage {
  return normaliseUiDefaultLanguage(runtimeEnv('UI_DEFAULT_LANGUAGE')).language
}

// The deployment edition, on the server and in the browser alike.
export function currentEdition(): Edition {
  return runtimeEnv('EDITION') === 'cn' ? 'cn' : 'global'
}

export function runtimeEnv(key: keyof RuntimeEnv): string {
  if (typeof window !== 'undefined') {
    const injected = (
      window as unknown as Record<string, RuntimeEnv | undefined>
    )[RUNTIME_ENV_GLOBAL]
    return injected?.[key] ?? ''
  }
  return serverRuntimeEnv()[key]
}
