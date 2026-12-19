import { cookies } from 'next/headers'
import { NextIntlClientProvider } from 'next-intl'
import { getMessages } from 'next-intl/server'
import { currentEdition, serverUiLanguageConfig } from '@/lib/runtimeEnv'
import {
  UI_LANGUAGE_CHOICE_COOKIE,
  uiLanguageOutsideLocale,
} from '@/lib/uiLanguage'

// The deletion card is localised for China under ADR-036 Decision 8. The
// surrounding app shell still uses its English document language (ADR-096).
export default async function SettingsLayout({
  children,
}: {
  children: React.ReactNode
}) {
  if (currentEdition() !== 'cn') return children
  const { offered, defaultLanguage } = serverUiLanguageConfig()
  const locale = uiLanguageOutsideLocale({
    localisedByChoice: true,
    choice: (await cookies()).get(UI_LANGUAGE_CHOICE_COOKIE)?.value,
    deploymentDefault: defaultLanguage,
    offered,
  })
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={await getMessages({ locale })}
    >
      {children}
    </NextIntlClientProvider>
  )
}
