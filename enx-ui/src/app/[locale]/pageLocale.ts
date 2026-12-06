import { notFound } from 'next/navigation'
import { isUiLanguage, type UiLanguage } from '@/lib/uiLanguage'

// The UI language of a /[locale] page; any other segment is a 404.
export async function pageUiLanguage(
  params: Promise<{ locale: string }>
): Promise<UiLanguage> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  return locale
}
