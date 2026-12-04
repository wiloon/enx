// UI language rules (ADR-096, GLOSSARY "UI language"). Plain values only: the
// proxy, the request config, the language switch and the page metadata call
// these, so the rules run in unit tests without Next, cookies or a browser.

export const UI_LANGUAGES = ['en', 'zh'] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]

// The UI language whose public pages have no URL prefix (ADR-096 Decision 3).
// A constant: the deployment default (UI_DEFAULT_LANGUAGE) does not move it.
export const UNPREFIXED_UI_LANGUAGE: UiLanguage = 'en'

export function isUiLanguage(value: unknown): value is UiLanguage {
  return (UI_LANGUAGES as readonly unknown[]).includes(value)
}

export type UiLanguageConfig = {
  // The UI languages this deployment offers (UI_LANGUAGES), in UI_LANGUAGES
  // order. Both unless the rollout switch narrows it (ADR-108).
  offered: readonly UiLanguage[]
  defaultLanguage: UiLanguage
}

// Resolves UI_LANGUAGES and UI_DEFAULT_LANGUAGE (ADR-108) from plain values;
// throws an Error naming the offending setting. Also run by the production
// launcher (scripts/launch.mjs, via Node's type stripping): keep this file free
// of imports and of syntax that needs a transform.
export function resolveUiLanguageConfig({
  languages,
  defaultLanguage,
}: {
  languages: string | undefined
  defaultLanguage: string | undefined
}): UiLanguageConfig {
  if (languages === undefined) {
    return {
      offered: UI_LANGUAGES,
      defaultLanguage: isUiLanguage(defaultLanguage) ? defaultLanguage : 'en',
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
  if (!offered.includes(UNPREFIXED_UI_LANGUAGE)) {
    throw new Error(
      `UI_LANGUAGES=${JSON.stringify(languages)} must include "${UNPREFIXED_UI_LANGUAGE}": untranslated pages render in English`
    )
  }
  const chosenDefault = defaultLanguage === undefined ? 'en' : defaultLanguage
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
// page in the unprefixed language, the query string kept. null when the path
// needs no redirect.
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

// Public pages localised in the URL: English unprefixed, Chinese under /zh.
// Each lives under app/[locale]/; add a path here when its page moves there.
export const LOCALISED_PATHS: readonly string[] = [
  '/',
  '/pricing',
  '/privacy',
  '/terms',
  '/refund',
  '/data-sources',
]

// Pages without a language prefix that have been translated, so they follow
// the UI language choice (ADR-096 Decision 4). Every other page outside
// [locale] is English whatever the visitor chose.
export const LOCALISED_BY_CHOICE_PATHS: readonly string[] = ['/welcome']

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
  return LOCALISED_BY_CHOICE_PATHS.includes(pathname)
}

// The URL of a localised path in a UI language. The landing root is `/` and
// `/zh`, with no trailing slash; a query or fragment rides along.
function localisedHref(path: string, language: UiLanguage): string {
  if (language === UNPREFIXED_UI_LANGUAGE) return path
  const rest =
    path.startsWith('/?') || path.startsWith('/#') ? path.slice(1) : path
  return rest === '/' ? `/${language}` : `/${language}${rest}`
}

// A link on a page in `language`: localised paths keep the page's language,
// every other path stays unprefixed.
export function hrefInUiLanguage(href: string, language: UiLanguage): string {
  const path = href.split(/[?#]/, 1)[0]
  return LOCALISED_PATHS.includes(path) ? localisedHref(href, language) : href
}

export type UiLanguageSwitch =
  { kind: 'navigate'; href: string } | { kind: 'stay' }

// Where choosing `target` in the language switch leads from `pathname`: the
// same page in that language, or nowhere on a page with no Chinese version.
export function uiLanguageSwitch(
  pathname: string,
  target: UiLanguage
): UiLanguageSwitch {
  const path = localisedPathOf(pathname)
  if (path === null) return { kind: 'stay' }
  return { kind: 'navigate', href: localisedHref(path, target) }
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
  return isUiLanguage(deploymentDefault) && offered.includes(deploymentDefault)
    ? deploymentDefault
    : 'en'
}

// Written by the language switch and by every localised page visit
// (UiLanguageBar, ADR-106), so the latest visit's language is the choice.
export const UI_LANGUAGE_CHOICE_COOKIE = 'catglish_ui_language'
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60

export function uiLanguageChoiceCookie(language: UiLanguage): string {
  return `${UI_LANGUAGE_CHOICE_COOKIE}=${language}; Max-Age=${ONE_YEAR_SECONDS}; Path=/; SameSite=Lax`
}

// Metadata `alternates` of a localised page: its own canonical, and both
// versions for hreflang.
export function localisedAlternates(
  path: string,
  language: UiLanguage,
  offered: readonly UiLanguage[] = UI_LANGUAGES
): { canonical: string; languages: Partial<Record<UiLanguage, string>> } {
  return {
    canonical: localisedHref(path, language),
    languages: Object.fromEntries(
      offered.map((offeredLanguage) => [
        offeredLanguage,
        localisedHref(path, offeredLanguage),
      ])
    ),
  }
}
