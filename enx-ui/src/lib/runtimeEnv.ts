import { SITE } from './site'
import {
  parseOfferedUiLanguages,
  resolveUiLanguageConfig,
  type UiLanguage,
  type UiLanguageConfig,
} from './uiLanguage'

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
  // The resolved UI_LANGUAGES, comma-separated (ADR-108): "en" or "en,zh".
  ENX_UI_LANGUAGES: string
}

export const RUNTIME_ENV_GLOBAL = '__ENX_ENV__'

// The UI languages this deployment offers and its default, resolved from
// UI_LANGUAGES / UI_DEFAULT_LANGUAGE on every call. The one reader the proxy,
// the request config, the sitemap and the page metadata share; throws on an
// invalid setting (the production launcher has already rejected it).
export function serverUiLanguageConfig(): UiLanguageConfig {
  return resolveUiLanguageConfig({
    languages: process.env.UI_LANGUAGES,
    defaultLanguage: process.env.UI_DEFAULT_LANGUAGE,
  })
}

// The offered UI languages, readable on the server and in the browser.
export function offeredUiLanguages(): readonly UiLanguage[] {
  return parseOfferedUiLanguages(runtimeEnv('ENX_UI_LANGUAGES'))
}

export function serverRuntimeEnv(): RuntimeEnv {
  return {
    ENX_UI_LANGUAGES: serverUiLanguageConfig().offered.join(','),
    ENX_EXTENSION_ID: process.env.ENX_EXTENSION_ID ?? SITE.chromeExtensionId,
    ENX_EXTENSION_WEB_STORE_URL:
      process.env.ENX_EXTENSION_WEB_STORE_URL || SITE.chromeWebStoreUrl,
    ENX_VERSION: process.env.ENX_VERSION ?? '',
    ENX_GIT_COMMIT: process.env.ENX_GIT_COMMIT ?? '',
    ENX_BUILD_TIME: process.env.ENX_BUILD_TIME ?? '',
  }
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
