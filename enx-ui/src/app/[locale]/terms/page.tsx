import type { Metadata } from 'next'
import { serverUiDefaultLanguage } from '@/lib/uiDefaultLanguage'
import { localisedAlternates } from '@/lib/uiLanguage'
import TermsEnPage, { metadata as en } from './TermsEn'
import TermsZhPage, { metadata as zh } from './TermsZh'
import { pageUiLanguage } from '../pageLocale'

// /terms (English) and /zh/terms (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/terms'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh : en),
    alternates: localisedAlternates(
      '/terms',
      locale,
      serverUiDefaultLanguage()
    ),
  }
}

export default async function TermsPage({
  params,
}: PageProps<'/[locale]/terms'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <TermsZhPage /> : <TermsEnPage />
}
