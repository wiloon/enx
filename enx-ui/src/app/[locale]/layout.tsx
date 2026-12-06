import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import UiLanguageBar from '@/components/site/UiLanguageBar'
import RootDocument, { rootMetadata } from '@/components/site/RootDocument'
import { UI_LANGUAGES, isUiLanguage, type UiLanguage } from '@/lib/uiLanguage'

// Root layout of the public pages localised in the URL (ADR-096 Decision 3):
// /privacy is in the deployment default language (proxy.ts rewrites it to
// /<default>/privacy, e.g. /zh/privacy when UI_DEFAULT_LANGUAGE=zh), and
// /en/privacy or /zh/privacy name a language outright. <html lang> comes from the URL; any other segment value is a 404.

// Every public page here renders per request (ADR-105): deployment
// configuration (extension ID, Clerk key, site origin) is read at runtime
// (ADR-031), so no page may be prerendered with build-time values. A page
// need not say so itself, and a force-static export would not take effect.
export const dynamic = 'force-dynamic'
export const dynamicParams = false

export const metadata = rootMetadata

export function generateStaticParams() {
  return UI_LANGUAGES.map((locale) => ({ locale }))
}

export default async function LocaleLayout({
  children,
  params,
}: LayoutProps<'/[locale]'>) {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  // Each prompt comes from the file of the language it offers; the close
  // button speaks the current page's language.
  const offer = async (language: UiLanguage) =>
    (await getTranslations({ locale: language, namespace: 'UiLanguageBar' }))(
      'offer'
    )
  const current = await getTranslations({
    locale,
    namespace: 'UiLanguageBar',
  })
  return (
    <RootDocument lang={locale}>
      {children}
      <UiLanguageBar
        prompts={{ en: await offer('en'), zh: await offer('zh') }}
        closeLabel={current('close')}
      />
    </RootDocument>
  )
}
