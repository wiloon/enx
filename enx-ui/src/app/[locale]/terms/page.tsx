import type { Metadata } from 'next'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { localisedAlternates } from '@/lib/uiLanguage'
import TermsEnPage, { legalMetadata as en } from './TermsEn'
import TermsZhPage, { legalMetadata as zh } from './TermsZh'
import { pageUiLanguage } from '../pageLocale'

// /terms (English) and /zh/terms (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/terms'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh() : en()),
    alternates: localisedAlternates(
      '/terms',
      locale,
      serverUiLanguageConfig().defaultLanguage,
      serverUiLanguageConfig().offered
    ),
  }
}

export default async function TermsPage({
  params,
}: PageProps<'/[locale]/terms'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <TermsZhPage /> : <TermsEnPage />
}
