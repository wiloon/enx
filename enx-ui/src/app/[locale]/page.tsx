import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createTranslator } from 'next-intl'
import SiteHeader from '@/components/site/SiteHeader'
import Hero from '@/components/site/Hero'
import DemoVideo from '@/components/site/DemoVideo'
import FeatureSection from '@/components/site/FeatureSection'
import HowItWorks from '@/components/site/HowItWorks'
import Comparison from '@/components/site/Comparison'
import InstallCTA from '@/components/site/InstallCTA'
import SiteFooter from '@/components/site/SiteFooter'
import { SITE } from '@/lib/site'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { isUiLanguage, localisedAlternates } from '@/lib/uiLanguage'

// Marketing landing page (ADR-013): / (English) and /zh (Chinese), ADR-096
// Decision 3. No auth, no data fetching; it renders per request with the rest
// of app/[locale]/ (ADR-105). The app itself lives at /app.

export async function generateMetadata({
  params,
}: PageProps<'/[locale]'>): Promise<Metadata> {
  const { locale } = await params
  if (!isUiLanguage(locale)) notFound()
  const t = createTranslator({
    locale,
    messages: (await import(`../../../messages/${locale}.json`)).default,
    namespace: 'Landing',
  })
  return {
    title: t('title', { siteName: SITE.name }),
    description: t('description', { siteName: SITE.name }),
    alternates: localisedAlternates(
      '/',
      locale,
      serverUiLanguageConfig().defaultLanguage,
      serverUiLanguageConfig().offered
    ),
  }
}

export default function LandingPage() {
  return (
    <>
      <SiteHeader />
      <main>
        <Hero />
        <DemoVideo />
        <FeatureSection />
        <HowItWorks />
        <Comparison />
        <InstallCTA />
      </main>
      <SiteFooter />
    </>
  )
}
