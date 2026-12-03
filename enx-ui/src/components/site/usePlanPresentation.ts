import { useFormatter, useLocale, useTranslations } from 'next-intl'
import {
  FREE_PLAN,
  PAID_FEATURE_KEYS,
  SUBSCRIPTION_PLANS,
  TOPUP_TIERS,
  freePlanFeatures,
  usdFormatOptions,
  type FreeFeature,
  type PlanOption,
  type TopupOption,
} from '@/lib/plans'

export interface SubscriptionCardCopy {
  option: PlanOption
  name: string
  priceLabel: string
  creditsLabel: string
  features: string[]
}

export interface TopupCardCopy {
  option: TopupOption
  name: string
  priceLabel: string
  creditsLabel: string
}

// The plan copy shared by /pricing, /billing and the home-page Hero: the
// numbers and rules come from lib/plans.ts, the words and the number formats
// from the active UI language (ADR-096). Works in server and client
// components, so each page keeps the language it is rendered in.
export function usePlanPresentation() {
  const t = useTranslations('Plans')
  const format = useFormatter()
  const language = useLocale()

  const price = (usd: number) =>
    format.number(usd, usdFormatOptions(language, usd))

  const subscriptionPlans: SubscriptionCardCopy[] = SUBSCRIPTION_PLANS.map(
    (option) => ({
      option,
      name: t(option.nameKey),
      priceLabel: t('priceMonthly', { price: price(option.priceUsd) }),
      creditsLabel: t('creditsMonthly', { credits: option.credits }),
      features: PAID_FEATURE_KEYS.map((key) => t(key)),
    })
  )

  const topupTiers: TopupCardCopy[] = TOPUP_TIERS.map((option) => ({
    option,
    name: t(option.nameKey),
    priceLabel: price(option.priceUsd),
    creditsLabel: t('creditsOnce', { credits: option.credits }),
  }))

  const freeFeature = (feature: FreeFeature): string => {
    switch (feature.key) {
      case 'freeLookupsCapped':
        return t(feature.key, { limit: feature.limit })
      case 'freeTrial':
        return t(feature.key, { amount: feature.amount, days: feature.days })
      default:
        return t(feature.key)
    }
  }

  return {
    free: {
      name: t(FREE_PLAN.nameKey),
      priceLabel: price(FREE_PLAN.priceUsd),
      note: t('freeNote'),
      // Eligibility and fallbacks are lib/plans.ts's; this only words them.
      features: (
        dailyLimit: number | null,
        trial?: { amount: number; ttlDays: number } | null
      ) => freePlanFeatures(dailyLimit, trial).map(freeFeature),
    },
    subscriptionPlans,
    topupTiers,
    rules: {
      subscriptionCredits: t('subscriptionCreditsRule'),
      creditCost: t('creditCostRule'),
      topupCredits: t('topupCreditsRule'),
    },
  }
}
