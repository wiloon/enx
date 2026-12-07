import type { Metadata } from 'next'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { localisedAlternates } from '@/lib/uiLanguage'
import PrivacyPolicyPage, { legalMetadata as en } from './PrivacyEn'
import PrivacyPolicyZhPage, { legalMetadata as zh } from './PrivacyZh'
import { pageUiLanguage } from '../pageLocale'

// /privacy (English) and /zh/privacy (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/privacy'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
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
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <PrivacyPolicyZhPage /> : <PrivacyPolicyPage />
}
