import { cookies, headers } from 'next/headers'
import { locale as localeSegment } from 'next/root-params'
import { getRequestConfig } from 'next-intl/server'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import {
  PATHNAME_HEADER,
  UI_LANGUAGE_CHOICE_COOKIE,
  isLocalisedByChoice,
  isUiLanguage,
  uiLanguageOutsideLocale,
  type UiLanguage,
} from '@/lib/uiLanguage'

// next-intl's request config, for both kinds of page (ADR-096):
// - under app/[locale]/ the URL's segment decides, so the page can stay
//   statically rendered (nothing here reads the request);
// - outside it (app/(default)/) the page has no segment, and its UI language
//   comes from lib/uiLanguage.ts.
export default getRequestConfig(async ({ locale: explicit }) => {
  const segment = explicit ?? (await localeSegment())
  const uiLanguage = isUiLanguage(segment)
    ? segment
    : await uiLanguageOfPageOutsideLocale()
  return {
    locale: uiLanguage,
    messages: (await import(`../../messages/${uiLanguage}.json`)).default,
  }
})

async function uiLanguageOfPageOutsideLocale(): Promise<UiLanguage> {
  // proxy.ts forwards the pathname of every page outside [locale].
  const pathname = (await headers()).get(PATHNAME_HEADER) ?? ''
  const config = serverUiLanguageConfig()
  return uiLanguageOutsideLocale({
    localisedByChoice: isLocalisedByChoice(pathname),
    choice: (await cookies()).get(UI_LANGUAGE_CHOICE_COOKIE)?.value,
    deploymentDefault: config.defaultLanguage,
    offered: config.offered,
  })
}
