// UI language rules (ADR-096, GLOSSARY "UI language"). Plain values only: the
// proxy, the request config, the language switch and the page metadata call
// these, so the rules run in unit tests without Next, cookies or a browser.

export const UI_LANGUAGES = ['en', 'zh'] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]

export function isUiLanguage(value: unknown): value is UiLanguage {
  return (UI_LANGUAGES as readonly unknown[]).includes(value)
}

// The deployment default UI language (UI_DEFAULT_LANGUAGE, ADR-106 Decision 4):
// the one language whose public pages have no URL prefix. Unset or empty is
// `en`; so is any value that is not a UI language, which is flagged `invalid`
// so the caller can warn. The one place the setting is interpreted alone.
export function normaliseUiDefaultLanguage(value: string | undefined): {
  language: UiLanguage
  invalid: boolean
} {
  if (value === undefined || value === '') {
    return { language: 'en', invalid: false }
  }
  if (isUiLanguage(value)) return { language: value, invalid: false }
  return { language: 'en', invalid: true }
}

// The public review deployment is the only China deployment without authentication.
export function isChinaReview(
  edition?: string,
  authProvider?: string
): boolean {
  return edition === 'cn' && authProvider === 'none'
}

export type UiLanguageConfig = {
  // The UI languages this deployment offers (UI_LANGUAGES), in UI_LANGUAGES
  // order. Both unless the rollout switch narrows it (ADR-108).
  offered: readonly UiLanguage[]
  // The deployment default (UI_DEFAULT_LANGUAGE): its public pages are
  // unprefixed (ADR-106 Decision 4).
  defaultLanguage: UiLanguage
}

// Resolves UI_LANGUAGES and UI_DEFAULT_LANGUAGE (ADR-108, ADR-106) from plain
// values; throws an Error naming the offending setting. Also run by the
// production launcher (scripts/launch.mjs, via Node's type stripping): keep
// this file free of imports and of syntax that needs a transform.
export function resolveUiLanguageConfig({
  languages,
  defaultLanguage,
  edition,
  authProvider,
}: {
  languages: string | undefined
  defaultLanguage: string | undefined
  edition?: string
  authProvider?: string
}): UiLanguageConfig {
  if (languages === undefined) {
    return {
      offered: UI_LANGUAGES,
      defaultLanguage: normaliseUiDefaultLanguage(defaultLanguage).language,
    }
  }
  const entries = languages.split(',').map((entry) => entry.trim())
  if (entries.some((entry) => entry === '')) {
    throw new Error(
      `UI_LANGUAGES=${JSON.stringify(languages)} has an empty entry; use a comma-separated list such as "en" or "en,zh"`
    )
  }
  const unknown = entries.filter((entry) => !isUiLanguage(entry))
  if (unknown.length > 0) {
    throw new Error(
      `UI_LANGUAGES has unknown language code(s) ${unknown.map((u) => JSON.stringify(u)).join(', ')}; known codes: ${UI_LANGUAGES.join(', ')}`
    )
  }
  const offered = UI_LANGUAGES.filter((language) => entries.includes(language))
  // Only the China review site blocks untranslated application pages.
  const chinaReview = isChinaReview(edition, authProvider)
  if (!chinaReview && !offered.includes('en')) {
    throw new Error(
      `UI_LANGUAGES=${JSON.stringify(languages)} must include "en": untranslated pages render in English`
    )
  }
  const chosenDefault = defaultLanguage ?? offered[0]
  if (!isUiLanguage(chosenDefault) || !offered.includes(chosenDefault)) {
    throw new Error(
      `UI_DEFAULT_LANGUAGE=${JSON.stringify(defaultLanguage)} must be one of the languages UI_LANGUAGES offers (${offered.join(', ')})`
    )
  }
  return { offered, defaultLanguage: chosenDefault }
}

// The offered languages as injected into the browser (runtimeEnv.ts); a
// missing value means both.
export function parseOfferedUiLanguages(
  injected: string | undefined
): readonly UiLanguage[] {
  const offered = (injected ?? '').split(',').filter(isUiLanguage)
  return offered.length > 0 ? offered : UI_LANGUAGES
}

// The language switch, the language bar and the other-language links exist
// only when there is another language to go to.
export function offersLanguageChoice(offered: readonly UiLanguage[]): boolean {
  return offered.length > 1
}

// Where a request for a language this deployment does not offer goes: the same
// page in the unprefixed (default) language, the query string kept. null when
// the path needs no redirect.
export function redirectToOfferedLanguage(
  pathname: string,
  search: string,
  offered: readonly UiLanguage[]
): string | null {
  // Next decodes the [locale] segment, so "/%7Ah" is "/zh" to the page.
  const slash = pathname.indexOf('/', 1)
  const first = slash === -1 ? pathname : pathname.slice(0, slash)
  let decodedFirst = first
  try {
    decodedFirst = decodeURIComponent(first)
  } catch {
    return null
  }
  const locale = decodedFirst.slice(1)
  if (!isUiLanguage(locale) || offered.includes(locale)) return null
  const rest = slash === -1 ? '/' : pathname.slice(slash)
  const path = localisedPathOf(`/${locale}${rest === '/' ? '' : rest}`)
  if (path === null) return null
  return `${path}${search}`
}

// Public pages localised in the URL: the deployment default language
// unprefixed, the other language under its prefix (/en or /zh).
// Each lives under app/[locale]/; add a path here when its page moves there.
export const LOCALISED_PATHS: readonly string[] = [
  '/',
  '/pricing',
  '/privacy',
  '/terms',
  '/refund',
  '/data-sources',
  '/beta',
]

// Pages without a language prefix that have been translated, so they follow
// the UI language choice (ADR-096 Decision 4). Every other page outside
// [locale] is English whatever the visitor chose.
// A root also covers its descendants (Clerk's catch-all steps under
// /sign-in and /sign-up).
export const LOCALISED_BY_CHOICE_PATHS: readonly string[] = [
  '/review',
  '/welcome',
  '/join',
  '/sign-in',
  '/sign-up',
]

// Internal request header: proxy.ts sets it to the actual pathname of every
// request outside [locale] and the API relay (overwriting any inbound value),
// so the request config can tell which page it is serving.
export const PATHNAME_HEADER = 'x-enx-pathname'

// The unprefixed form of a localised path, accepting a /zh or /en prefix;
// null for any other path.
function localisedPathOf(pathname: string): string | null {
  const match = /^\/(en|zh)(\/.*)?$/.exec(pathname)
  const path = match ? (match[2] ?? '/') : pathname
  return LOCALISED_PATHS.includes(path) ? path : null
}

export function isLocalisedPath(pathname: string): boolean {
  return localisedPathOf(pathname) !== null
}

export function isLocalisedByChoice(pathname: string): boolean {
  return LOCALISED_BY_CHOICE_PATHS.some(
    (root) => pathname === root || pathname.startsWith(`${root}/`)
  )
}

// The URL of a localised path in a UI language, given the deployment default
// (whose pages are unprefixed). The landing root is `/` and `/zh`, with no
// trailing slash; a query or fragment rides along.
function localisedHref(
  path: string,
  language: UiLanguage,
  defaultLanguage: UiLanguage
): string {
  if (language === defaultLanguage) return path
  const rest =
    path.startsWith('/?') || path.startsWith('/#') ? path.slice(1) : path
  return rest === '/' ? `/${language}` : `/${language}${rest}`
}

// A link on a page in `language`: localised paths keep the page's language,
// every other path stays unprefixed.
export function hrefInUiLanguage(
  href: string,
  language: UiLanguage,
  defaultLanguage: UiLanguage
): string {
  const path = href.split(/[?#]/, 1)[0]
  return LOCALISED_PATHS.includes(path)
    ? localisedHref(href, language, defaultLanguage)
    : href
}

export type UiLanguageSwitch =
  { kind: 'navigate'; href: string } | { kind: 'stay' }

// Where choosing `target` in the language switch leads from `pathname`: the
// same page in that language, or nowhere on a page with no Chinese version.
export function uiLanguageSwitch(
  pathname: string,
  target: UiLanguage,
  defaultLanguage: UiLanguage
): UiLanguageSwitch {
  const path = localisedPathOf(pathname)
  if (path === null) return { kind: 'stay' }
  return {
    kind: 'navigate',
    href: localisedHref(path, target, defaultLanguage),
  }
}

// The UI language of a page outside [locale]. Only a page localised by choice
// follows the visitor's choice, then the deployment's default; any other page
// is English.
export function uiLanguageOutsideLocale({
  localisedByChoice,
  choice,
  deploymentDefault,
  offered = UI_LANGUAGES,
}: {
  localisedByChoice: boolean
  choice: string | undefined
  deploymentDefault: string | undefined
  // A choice or default outside the offered languages is ignored (ADR-108).
  offered?: readonly UiLanguage[]
}): UiLanguage {
  if (!localisedByChoice) return 'en'
  if (isUiLanguage(choice) && offered.includes(choice)) return choice
  const fallback = normaliseUiDefaultLanguage(deploymentDefault).language
  return offered.includes(fallback) ? fallback : 'en'
}

// Written by the language switch and by every localised page visit
// (UiLanguageBar, ADR-106), so the latest visit's language is the choice.
export const UI_LANGUAGE_CHOICE_COOKIE = 'catglish_ui_language'
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60

export function uiLanguageChoiceCookie(language: UiLanguage): string {
  return `${UI_LANGUAGE_CHOICE_COOKIE}=${language}; Max-Age=${ONE_YEAR_SECONDS}; Path=/; SameSite=Lax`
}

// Metadata `alternates` of a localised page: its own canonical, and the
// offered versions for hreflang.
export function localisedAlternates(
  path: string,
  language: UiLanguage,
  defaultLanguage: UiLanguage,
  offered: readonly UiLanguage[] = UI_LANGUAGES
): { canonical: string; languages: Partial<Record<UiLanguage, string>> } {
  return {
    canonical: localisedHref(path, language, defaultLanguage),
    languages: Object.fromEntries(
      offered.map((offeredLanguage) => [
        offeredLanguage,
        localisedHref(path, offeredLanguage, defaultLanguage),
      ])
    ),
  }
}
