import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import SiteHeader from '@/components/site/SiteHeader'
import SiteFooter from '@/components/site/SiteFooter'
import PriceCard from '@/components/site/PriceCard'
import PricingCta from '@/components/site/PricingCta'
import { usePlanPresentation } from '@/components/site/usePlanPresentation'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'

// Public pricing page (LAUNCH-CHECKLIST §7.3). Visitors decide before they
// sign up, and Stripe's review expects prices to be visible without an
// account. It only shows prices: checkout lives on the signed-in /billing
// page, which renders the same plan presentation through the same PriceCard.
// Annual billing is not offered yet (LAUNCH-CHECKLIST §0.3), so none is shown.
//
// Not async, so it can read the UI language's messages; page.tsx loads the
// enx-api values it shows.
export default function PricingView({
  freeDailyLookupLimit,
  trial,
}: {
  freeDailyLookupLimit: number | null
  trial: { amount: number; ttlDays: number } | null
}) {
  const t = useTranslations('PricingPage')
  const language = useLocale()
  const plans = usePlanPresentation()
  const freeFeatures = plans.free.features(freeDailyLookupLimit, trial)

  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl space-y-16 px-4 py-16 sm:px-6">
        <header className="mx-auto max-w-2xl text-center">
          <h1 className="text-4xl font-bold tracking-tight">{t('heading')}</h1>
          <p className="mt-4 text-lg text-muted-foreground">{t('intro')}</p>
        </header>

        <section aria-labelledby="plans-heading" className="space-y-4">
          <h2 id="plans-heading" className="text-2xl font-semibold">
            {t('monthlyHeading')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t('monthlyIntro', {
              subscriptionRule: plans.rules.subscriptionCredits,
              costRule: plans.rules.creditCost,
            })}
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <PriceCard
              name={plans.free.name}
              priceLabel={plans.free.priceLabel}
              features={freeFeatures}
              action={<PricingCta label={t('getStarted')} variant="outline" />}
            >
              <p className="text-xs text-muted-foreground">{plans.free.note}</p>
            </PriceCard>
            {plans.subscriptionPlans.map((plan) => (
              <PriceCard
                key={plan.option.plan}
                name={plan.name}
                priceLabel={plan.priceLabel}
                creditsLabel={plan.creditsLabel}
                features={plan.features}
                action={<PricingCta label={t('subscribe')} />}
              />
            ))}
          </div>
        </section>

        <section aria-labelledby="topup-heading" className="space-y-4">
          <h2 id="topup-heading" className="text-2xl font-semibold">
            {t('topupHeading')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {plans.rules.topupCredits}
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {plans.topupTiers.map((tier) => (
              <PriceCard
                key={tier.option.tier}
                name={tier.name}
                priceLabel={tier.priceLabel}
                creditsLabel={tier.creditsLabel}
                action={<PricingCta label={t('buy')} variant="outline" />}
              />
            ))}
          </div>
        </section>

        <p className="text-center text-sm text-muted-foreground">
          {t.rich('note', {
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
