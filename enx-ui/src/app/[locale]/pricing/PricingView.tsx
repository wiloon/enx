import { useTranslations } from 'next-intl'
import PriceCard from '@/components/site/PriceCard'
import PricingCta from '@/components/site/PricingCta'
import { usePlanPresentation } from '@/components/site/usePlanPresentation'
import PricingShell, { usePolicyLinks } from './PricingShell'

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
  const policyLinks = usePolicyLinks()
  const plans = usePlanPresentation()
  const freeFeatures = plans.free.features(freeDailyLookupLimit, trial)

  return (
    <PricingShell intro={t('intro')} note={t.rich('note', policyLinks)}>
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
    </PricingShell>
  )
}
