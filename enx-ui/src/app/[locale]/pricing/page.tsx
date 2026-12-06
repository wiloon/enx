import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createTranslator } from 'next-intl'
import { currentEdition } from '@/lib/runtimeEnv'
import { loadFreeDailyLookupLimit } from '@/lib/freeDailyLookupLimit'
import { SITE } from '@/lib/site'
import { loadTrialTerms } from '@/lib/trialTerms'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { isUiLanguage, localisedAlternates } from '@/lib/uiLanguage'
import CnPricingView from './CnPricingView'
import PricingView from './PricingView'

// /pricing (English) and /zh/pricing (Chinese), ADR-096 Decision 3.
//
// Dynamic: the Free card reads the effective free daily lookup ceiling and
// sign-up trial terms from enx-api on each request (ADR-029, ADR-098 Decision
// 9), including deployment env overrides.
export const dynamic = 'force-dynamic'

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/pricing'>): Promise<Metadata> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  const t = createTranslator({
    locale,
    messages: (await import(`../../../../messages/${locale}.json`)).default,
    namespace: 'PricingPage',
  })
  return {
    title: t('title', { siteName: SITE.name }),
    description: t(
      currentEdition() === 'cn' ? 'cnDescription' : 'description',
      {
        siteName: SITE.name,
      }
    ),
    alternates: localisedAlternates(
      '/pricing',
      locale,
      serverUiLanguageConfig().defaultLanguage,
      serverUiLanguageConfig().offered
    ),
  }
}

export default async function PricingPage({
  params,
}: PageProps<'/[locale]/pricing'>) {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  // The China review deployment has no enx-api: render before any call to it.
  if (currentEdition() === 'cn') return <CnPricingView />
  const [freeDailyLookupLimit, trialTerms] = await Promise.all([
    loadFreeDailyLookupLimit(),
    loadTrialTerms(),
  ])
  const trial =
    trialTerms.status === 'terms'
      ? { amount: trialTerms.amount, ttlDays: trialTerms.ttlDays }
      : null
  return (
    <PricingView freeDailyLookupLimit={freeDailyLookupLimit} trial={trial} />
  )
}
