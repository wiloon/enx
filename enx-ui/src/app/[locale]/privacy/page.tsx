import type { Metadata } from 'next'
import { serverUiDefaultLanguage } from '@/lib/uiDefaultLanguage'
import { localisedAlternates } from '@/lib/uiLanguage'
import PrivacyPolicyPage, { metadata as en } from './PrivacyEn'
import PrivacyPolicyZhPage, { metadata as zh } from './PrivacyZh'
import { pageUiLanguage } from '../pageLocale'

// /privacy (English) and /zh/privacy (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/privacy'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh : en),
    alternates: localisedAlternates(
      '/privacy',
      locale,
      serverUiDefaultLanguage()
    ),
  }
}

export default async function PrivacyPage({
  params,
}: PageProps<'/[locale]/privacy'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <PrivacyPolicyZhPage /> : <PrivacyPolicyPage />
}
