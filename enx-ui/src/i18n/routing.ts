import { defineRouting } from 'next-intl/routing'
import { UI_LANGUAGES, type UiLanguage } from '@/lib/uiLanguage'

// next-intl routing for the pages under app/[locale]/ (ADR-096 Decision 3,
// ADR-106 Decision 4): the deployment default language unprefixed, the other
// under its prefix, and the default's own prefix redirected to the unprefixed
// URL. Only the URL decides: no Accept-Language or cookie detection, and no
// next-intl cookie (the UI language choice cookie is the switch's alone).
export function routingFor(defaultLanguage: UiLanguage) {
  return defineRouting({
    locales: UI_LANGUAGES,
    defaultLocale: defaultLanguage,
    localePrefix: 'as-needed',
    localeDetection: false,
    localeCookie: false,
    // The pages' metadata carries hreflang (lib/uiLanguage.ts).
    alternateLinks: false,
  })
}
