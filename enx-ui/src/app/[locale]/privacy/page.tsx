import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { isUiLanguage, localisedAlternates } from '@/lib/uiLanguage'
import PrivacyPolicyPage, { legalMetadata as en } from './PrivacyEn'
import PrivacyPolicyZhPage, { legalMetadata as zh } from './PrivacyZh'

// /privacy (English) and /zh/privacy (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/privacy'>): Promise<Metadata> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  return {
    ...(locale === 'zh' ? zh() : en()),
    alternates: localisedAlternates(
      '/privacy',
      locale,
      serverUiLanguageConfig().defaultLanguage,
      serverUiLanguageConfig().offered
    ),
  }
}

export default async function PrivacyPage({
  params,
}: PageProps<'/[locale]/privacy'>) {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  return locale === 'zh' ? <PrivacyPolicyZhPage /> : <PrivacyPolicyPage />
}
