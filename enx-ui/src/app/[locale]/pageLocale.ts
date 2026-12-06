import { notFound } from 'next/navigation'
import {
  createTranslator,
  type Messages,
  type NamespaceKeys,
  type NestedKeyOf,
} from 'next-intl'
import { isUiLanguage, type UiLanguage } from '@/lib/uiLanguage'

// The UI language of a /[locale] page; any other segment is a 404.
export async function pageUiLanguage(
  params: Promise<{ locale: string }>
): Promise<UiLanguage> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  return locale
}

// A translator for one message namespace, for a page's generateMetadata.
export async function pageTranslator<
  N extends NamespaceKeys<Messages, NestedKeyOf<Messages>>,
>(locale: UiLanguage, namespace: N) {
  const messages: Messages = (await import(`../../../messages/${locale}.json`))
    .default
  return createTranslator({ locale, messages, namespace })
}
