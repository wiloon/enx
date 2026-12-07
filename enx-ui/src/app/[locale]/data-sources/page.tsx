import type { Metadata } from 'next'
import { serverUiDefaultLanguage } from '@/lib/uiDefaultLanguage'
import { localisedAlternates } from '@/lib/uiLanguage'
import DataSourcesPage, { metadata as en } from './DataSourcesEn'
import DataSourcesZhPage, { metadata as zh } from './DataSourcesZh'
import { pageUiLanguage } from '../pageLocale'

// /data-sources (English) and /zh/data-sources (Chinese), ADR-096 Decision 3.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/data-sources'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  return {
    ...(locale === 'zh' ? zh : en),
    alternates: localisedAlternates(
      '/data-sources',
      locale,
      serverUiDefaultLanguage()
    ),
  }
}

export default async function Page({
  params,
}: PageProps<'/[locale]/data-sources'>) {
  const locale = await pageUiLanguage(params)
  return locale === 'zh' ? <DataSourcesZhPage /> : <DataSourcesPage />
}
