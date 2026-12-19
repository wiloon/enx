import { createTranslator, type Messages } from 'next-intl'
import en from '../../messages/en.json'
import zh from '../../messages/zh.json'

// A jest stand-in for next-intl/server, which refuses to load outside the
// Next.js server runtime. Use it as
//   jest.mock('next-intl/server', () =>
//     jest.requireActual('@/test-utils/serverIntl'))
// getTranslations({ locale?, namespace }) reads the real message catalog and
// interpolates values; without a locale it uses the one set by setServerLocale
// (the request locale getLocale returns).

const MESSAGES: Record<string, Messages> = { en, zh } as Record<
  string,
  Messages
>

let requestLocale = 'en'

export function setServerLocale(locale: string) {
  requestLocale = locale
}

export async function getLocale() {
  return requestLocale
}

export async function getMessages({
  locale = requestLocale,
}: { locale?: string } = {}) {
  return MESSAGES[locale]
}

export async function getTranslations({
  locale,
  namespace,
}: {
  locale?: string
  namespace: string
}) {
  const lang = locale ?? requestLocale
  return createTranslator({
    locale: lang,
    messages: MESSAGES[lang],
    namespace,
  } as never) as (key: string, values?: Record<string, string>) => string
}
