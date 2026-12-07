import type { Metadata } from 'next'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { localisedAlternates } from '@/lib/uiLanguage'
import RefundPolicyPage, { legalMetadata as en } from './RefundEn'
import RefundPolicyZhPage, { legalMetadata as zh } from './RefundZh'
import { pageUiLanguage } from '../pageLocale'

// /refund (English) and /zh/refund (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/refund'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh() : en()),
    alternates: localisedAlternates(
      '/refund',
      locale,
      serverUiLanguageConfig().defaultLanguage,
      serverUiLanguageConfig().offered
    ),
  }
}

export default async function RefundPage({
  params,
}: PageProps<'/[locale]/refund'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <RefundPolicyZhPage /> : <RefundPolicyPage />
}
