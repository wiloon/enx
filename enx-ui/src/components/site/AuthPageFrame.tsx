import { getLocale, getTranslations } from 'next-intl/server'
import UiLanguageBar from '@/components/site/UiLanguageBar'
import ServerLanguageSync from '@/components/site/ServerLanguageSync'
import UiLanguageSwitch from '@/components/site/UiLanguageSwitch'
import type { UiLanguage } from '@/lib/uiLanguage'

// The page around the auth adapter's form on /sign-in and /sign-up (ADR-096
// Decision 7, ADR-106): the language switch above the form, outside the
// widget, and the language bar as an overlay. Both read the server-resolved
// language, because these routes have no language in the URL.
export default async function AuthPageFrame({
  children,
}: {
  children: React.ReactNode
}) {
  const locale = (await getLocale()) as UiLanguage
  const offer = async (language: UiLanguage) =>
    (await getTranslations({ locale: language, namespace: 'UiLanguageBar' }))(
      'offer'
    )
  const current = await getTranslations({
    locale,
    namespace: 'UiLanguageBar',
  })
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-8">
      <ServerLanguageSync language={locale} />
      <div className="flex w-full max-w-md justify-end">
        <UiLanguageSwitch
          variant="bar"
          className="inline-flex rounded-sm text-sm font-medium text-muted-foreground transition-colors hover:text-foreground active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        />
      </div>
      {children}
      <UiLanguageBar
        prompts={{ en: await offer('en'), zh: await offer('zh') }}
        closeLabel={current('close')}
        renderedLocale={locale}
      />
    </main>
  )
}
