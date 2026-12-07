import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { isUiLanguage, localisedAlternates } from '@/lib/uiLanguage'
import RefundPolicyPage, { legalMetadata as en } from './RefundEn'
import RefundPolicyZhPage, { legalMetadata as zh } from './RefundZh'

// /refund (English) and /zh/refund (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/refund'>): Promise<Metadata> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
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
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  return locale === 'zh' ? <RefundPolicyZhPage /> : <RefundPolicyPage />
}
