import { useTranslations } from 'next-intl'
import PriceCard from '@/components/site/PriceCard'
import { cnTopupPreview } from '@/lib/cnEdition'
import PricingShell, { usePolicyLinks } from './PricingShell'

// The China public review deployment's pricing (#1424, ADR-104): the three
// RMB top-up tiers as a preview and a "purchase opening soon" note. No free or
// trial offer, no subscription and no buy button. Static: it reads nothing
// from enx-api, so the review site renders without one. Phase 3 replaces the
// preview with the enx-api pricing response.
export default function CnPricingView() {
  const t = useTranslations('PricingPage')
  const plans = useTranslations('Plans')
  const policyLinks = usePolicyLinks()
  return (
    <PricingShell intro={t('cnIntro')} note={t.rich('cnNote', policyLinks)}>
      <section aria-labelledby="topup-heading" className="space-y-4">
        <h2 id="topup-heading" className="text-2xl font-semibold">
          {t('topupHeading')}
        </h2>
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
    </PricingShell>
  )
}
