import { resolveEdition, type Edition } from './edition'
import { SITE } from './site'
import { serverUiDefaultLanguage } from './uiDefaultLanguage'
import {
  UI_LANGUAGES,
  isChinaReview,
  normaliseUiDefaultLanguage,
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
  // The resolved UI languages, comma-separated (ADR-108).
  ENX_UI_LANGUAGES: string
  // The normalised deployment default UI language, "en" or "zh" (ADR-106).
  UI_DEFAULT_LANGUAGE: UiLanguage
  // The deployment edition, "global" or "cn" (#1424).
  EDITION: Edition
  REVIEW_MODE: 'true' | ''
  // The Sentry DSN of this deployment (ADR-117), trimmed; empty means error
  // reporting is off (the China edition stays off).
  SENTRY_DSN: string
  // Only an explicit opt-in exposes the website theme preference.
  ENX_THEME_SWITCH_ENABLED: 'true' | ''
  // Reading features ship disabled in both editions (ADR-175).
  ENX_READING_POSITIONS_ENABLED: 'true' | ''
  ENX_PINNED_SENTENCES_ENABLED: 'true' | ''
  ENX_REVIEW_ENABLED: 'true' | ''
}

export const RUNTIME_ENV_GLOBAL = '__ENX_ENV__'

// The UI languages this deployment offers and its default, resolved from
// UI_LANGUAGES / UI_DEFAULT_LANGUAGE on every call. The one reader the proxy,
// the request config, the sitemap and the page metadata share; throws on an
// invalid setting (the production launcher has already rejected it). When
// UI_LANGUAGES is unset, the default goes through serverUiDefaultLanguage so
// an invalid value still warns once (ADR-106).
export function serverUiLanguageConfig(): UiLanguageConfig {
  if (process.env.UI_LANGUAGES === undefined) {
    return {
      offered: UI_LANGUAGES,
      defaultLanguage: serverUiDefaultLanguage(),
    }
  }
  return resolveUiLanguageConfig({
    languages: process.env.UI_LANGUAGES,
    defaultLanguage: process.env.UI_DEFAULT_LANGUAGE,
    edition: process.env.EDITION,
    authProvider: process.env.AUTH_PROVIDER,
  })
}

// The offered UI languages, readable on the server and in the browser.
export function offeredUiLanguages(): readonly UiLanguage[] {
  return parseOfferedUiLanguages(runtimeEnv('ENX_UI_LANGUAGES'))
}

export function serverReviewMode(): boolean {
  return isChinaReview(
    resolveEdition(process.env.EDITION),
    process.env.AUTH_PROVIDER
  )
}

// Deployment policy served to compatible extensions by /popup-policy.
export function serverPopupStatsEnabled(): boolean {
  return process.env.ENX_POPUP_STATS_ENABLED === 'true'
}

export function reviewMode(): boolean {
  return runtimeEnv('REVIEW_MODE') === 'true'
}

export function serverRuntimeEnv(): RuntimeEnv {
  const edition = resolveEdition(process.env.EDITION)
  return {
    ENX_UI_LANGUAGES: serverUiLanguageConfig().offered.join(','),
    ENX_EXTENSION_ID: process.env.ENX_EXTENSION_ID ?? SITE.chromeExtensionId,
    ENX_EXTENSION_WEB_STORE_URL:
      edition === 'cn'
        ? ''
        : process.env.ENX_EXTENSION_WEB_STORE_URL || SITE.chromeWebStoreUrl,
    ENX_VERSION: process.env.ENX_VERSION ?? '',
    ENX_GIT_COMMIT: process.env.ENX_GIT_COMMIT ?? '',
    ENX_BUILD_TIME: process.env.ENX_BUILD_TIME ?? '',
    UI_DEFAULT_LANGUAGE: serverUiLanguageConfig().defaultLanguage,
    EDITION: edition,
    REVIEW_MODE: serverReviewMode() ? 'true' : '',
    SENTRY_DSN: (process.env.SENTRY_DSN ?? '').trim(),
    ENX_THEME_SWITCH_ENABLED:
      process.env.ENX_THEME_SWITCH_ENABLED === 'true' ? 'true' : '',
    ENX_READING_POSITIONS_ENABLED:
      process.env.ENX_READING_POSITIONS_ENABLED === 'true' ? 'true' : '',
    ENX_PINNED_SENTENCES_ENABLED:
      process.env.ENX_PINNED_SENTENCES_ENABLED === 'true' ? 'true' : '',
    ENX_REVIEW_ENABLED: process.env.ENX_REVIEW_ENABLED === 'true' ? 'true' : '',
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

export function themeSwitchEnabled(): boolean {
  return runtimeEnv('ENX_THEME_SWITCH_ENABLED') === 'true'
}

export function readingPositionsEnabled(): boolean {
  return runtimeEnv('ENX_READING_POSITIONS_ENABLED') === 'true'
}

export function pinnedSentencesEnabled(): boolean {
  return runtimeEnv('ENX_PINNED_SENTENCES_ENABLED') === 'true'
}

export function reviewEnabled(): boolean {
  return runtimeEnv('ENX_REVIEW_ENABLED') === 'true'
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
