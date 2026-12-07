import type { Metadata } from 'next'
import { serverUiDefaultLanguage } from '@/lib/uiDefaultLanguage'
import { localisedAlternates } from '@/lib/uiLanguage'
import RefundPolicyPage, { metadata as en } from './RefundEn'
import RefundPolicyZhPage, { metadata as zh } from './RefundZh'
import { pageUiLanguage } from '../pageLocale'

// /refund (English) and /zh/refund (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/refund'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh : en),
    alternates: localisedAlternates(
      '/refund',
      locale,
      serverUiDefaultLanguage()
    ),
  }
}

export default async function RefundPage({
  params,
}: PageProps<'/[locale]/refund'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <RefundPolicyZhPage /> : <RefundPolicyPage />
}
