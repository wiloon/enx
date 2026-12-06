import { createTranslator, type Messages } from 'next-intl'
import en from '../../messages/en.json'
import zh from '../../messages/zh.json'

// A jest stand-in for next-intl/server, which refuses to load outside the
// Next.js server runtime. Use it as
//   jest.mock('next-intl/server', () =>
//     jest.requireActual('@/test-utils/serverIntl'))
// getTranslations({ locale, namespace }) reads the real message catalog.

const MESSAGES: Record<string, Messages> = { en, zh } as Record<
  string,
  Messages
>

export async function getTranslations({
  locale,
  namespace,
}: {
  locale: string
  namespace: string
}) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace,
  } as never) as (key: string, values?: Record<string, string>) => string
}
