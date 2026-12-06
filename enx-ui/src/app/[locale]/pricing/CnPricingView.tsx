import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import SiteHeader from '@/components/site/SiteHeader'
import SiteFooter from '@/components/site/SiteFooter'
import PriceCard from '@/components/site/PriceCard'
import { cnTopupPreview } from '@/lib/cnEdition'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'

// The China public review deployment's pricing (#1424, ADR-104): the three
// RMB top-up tiers as a preview and a "purchase opening soon" note. No free or
// trial offer, no subscription and no buy button. Static: it reads nothing
// from enx-api, so the review site renders without one. Phase 3 replaces the
// preview with the enx-api pricing response.
export default function CnPricingView() {
  const t = useTranslations('PricingPage')
  const plans = useTranslations('Plans')
  const language = useLocale()
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl space-y-16 px-4 py-16 sm:px-6">
        <header className="mx-auto max-w-2xl text-center">
          <h1 className="text-4xl font-bold tracking-tight">{t('heading')}</h1>
          <p className="mt-4 text-lg text-muted-foreground">{t('cnIntro')}</p>
        </header>

        <section aria-labelledby="topup-heading" className="space-y-4">
          <h2 id="topup-heading" className="text-2xl font-semibold">
            {t('topupHeading')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {plans('topupCreditsRule')}
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {cnTopupPreview().map(({ option, priceCny }) => (
              <PriceCard
                key={option.tier}
                name={plans(option.nameKey)}
                priceLabel={plans('priceCny', { price: priceCny })}
                creditsLabel={plans('creditsOnce', { credits: option.credits })}
              />
            ))}
          </div>
          <p role="status" className="text-sm font-medium">
            {t('purchaseComingSoon')}
          </p>
        </section>

        <p className="text-center text-sm text-muted-foreground">
          {t.rich('cnNote', {
            refund: (chunks) => (
              <Link
                href={hrefInUiLanguage(
                  '/refund',
                  language,
                  currentUiDefaultLanguage()
                )}
                className="underline hover:text-foreground"
              >
                {chunks}
              </Link>
            ),
            terms: (chunks) => (
              <Link
                href={hrefInUiLanguage(
                  '/terms',
                  language,
                  currentUiDefaultLanguage()
                )}
                className="underline hover:text-foreground"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      </main>
      <SiteFooter />
    </>
  )
}
