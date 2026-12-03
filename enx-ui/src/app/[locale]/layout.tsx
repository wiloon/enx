import { notFound } from 'next/navigation'
import RootDocument, { rootMetadata } from '@/components/site/RootDocument'
import { UI_LANGUAGES, isUiLanguage } from '@/lib/uiLanguage'

// Root layout of the public pages localised in the URL (ADR-096 Decision 3):
// /privacy is English (proxy.ts rewrites it to /en/privacy), /zh/privacy
// Chinese. <html lang> comes from the URL; any other segment value is a 404.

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
  return <RootDocument lang={locale}>{children}</RootDocument>
}
