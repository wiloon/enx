// The "view in the other language" bar (ADR-106): who is offered it, and the
// one site-wide marker that keeps it to a single first appearance. Plain
// values only, so the rule runs in unit tests without a browser.

import type { UiLanguage } from './uiLanguage'

// Browser storage key of the marker, written when the bar first appears.
export const LANGUAGE_BAR_SHOWN_KEY = 'catglish_language_bar_shown'

function baseLanguage(tag: string | undefined): string {
  return (tag ?? '').toLowerCase().split('-', 1)[0]
}

// The language to offer on a page in `page`, or null for no bar. Only the
// first preferred language counts: `en` or `zh` (any variant) that differs
// from the page offers that language. Anything else, or a bar already shown,
// offers nothing. The choice cookie plays no part.
export function languageBarOffer({
  page,
  languages,
  shown,
}: {
  page: UiLanguage
  languages: readonly string[]
  shown: boolean
}): UiLanguage | null {
  if (shown) return null
  const first = baseLanguage(languages[0])
  if (first !== 'en' && first !== 'zh') return null
  return first === page ? null : first
}

// The UI language of a localised page from the browser's URL: the other
// language's prefix means that language, every other localised page is in the
// deployment default (ADR-106 Decision 4).
export function uiLanguageOfPathname(
  pathname: string,
  defaultLanguage: UiLanguage
): UiLanguage {
  const other: UiLanguage = defaultLanguage === 'en' ? 'zh' : 'en'
  return pathname === `/${other}` || pathname.startsWith(`/${other}/`)
    ? other
    : defaultLanguage
}
