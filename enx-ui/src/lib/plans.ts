import { SubscriptionPlan, TopupTier } from '@/services/api'

// These numbers are what a real visitor is charged, so they must match the
// Stripe catalog EXACTLY:
//   prices  -> w10n-config/infra/stripe/opentofu/enx/variables.tf
//   credits -> enx-api/config.toml [stripe.credits]
// Changing one without the others means the page advertises one thing and
// the card is charged another. All three were set together on 2026-09-17.
//
// The values are provisional and will be revisited after a few weeks of real
// usage (see w10n-config/enx/pricing-decision-2026-09.md), but they are no
// longer placeholders -- production is publicly reachable and a stranger can
// subscribe.
//
// Lookups are not "unlimited" on any tier: every tier has a daily ceiling
// (ADR-029). The Free card reads the effective free ceiling from enx-api at
// request time; paid cards omit the subscribed ceiling, which only protects
// the API.

// Display copy lives in the message files (`Plans` namespace, ADR-096). This
// module keeps the identifiers, the numbers, the message keys, and the rule
// for which Free-card lines apply; components/site/usePlanPresentation turns
// them into the strings a card shows. The copy for what a credit buys (AI
// features are billed by tokens, [stripe.costs.*] in enx-api/config.toml,
// ADR-014, with a floor of 1 credit per call) and for the two credit pools
// (ADR-009 D2) is in the same namespace, shared by /pricing and /billing.

/** Message keys under `Plans` that name a card. */
export type PlanNameKey =
  | 'nameFree'
  | 'namePro'
  | 'nameProPlus'
  | 'nameMax'
  | 'nameSmall'
  | 'nameMedium'
  | 'nameLarge'

/** What every paid plan adds on top of Free; the plans differ only in credits. */
export const PAID_FEATURE_KEYS = [
  'paidEverythingInFree',
  'paidAiTranslation',
] as const

export interface PlanOption {
  plan: SubscriptionPlan
  nameKey: PlanNameKey
  /** US dollars per month. */
  priceUsd: number
  /** Credits granted every month. */
  credits: number
}

export const SUBSCRIPTION_PLANS: PlanOption[] = [
  { plan: 'pro', nameKey: 'namePro', priceUsd: 3.99, credits: 500 },
  { plan: 'pro-plus', nameKey: 'nameProPlus', priceUsd: 9.99, credits: 1500 },
  { plan: 'max', nameKey: 'nameMax', priceUsd: 19.99, credits: 4000 },
]

/** One feature line of the Free card; the UI edge formats it. */
export type FreeFeature =
  | { key: 'freeUnderlines' }
  | { key: 'freeLookupsCapped'; limit: number }
  | { key: 'freeLookupsLimited' }
  | { key: 'freeWordList' }
  | { key: 'freeTrial'; amount: number; days: number }

/** Free-card feature lines; `dailyLimit` null/unusable → no-number copy. */
export function freePlanFeatures(
  dailyLimit: number | null,
  trial?: { amount: number; ttlDays: number } | null
): FreeFeature[] {
  const features: FreeFeature[] = [
    { key: 'freeUnderlines' },
    dailyLimit !== null && Number.isSafeInteger(dailyLimit) && dailyLimit > 0
      ? { key: 'freeLookupsCapped', limit: dailyLimit }
      : { key: 'freeLookupsLimited' },
    { key: 'freeWordList' },
  ]
  if (
    trial &&
    Number.isSafeInteger(trial.amount) &&
    trial.amount > 0 &&
    Number.isSafeInteger(trial.ttlDays) &&
    trial.ttlDays > 0
  ) {
    features.push({
      key: 'freeTrial',
      amount: trial.amount,
      days: trial.ttlDays,
    })
  }
  return features
}

// What a signed-in user gets without paying.
export const FREE_PLAN = {
  nameKey: 'nameFree',
  priceUsd: 0,
} as const satisfies { nameKey: PlanNameKey; priceUsd: number }

export interface TopupOption {
  tier: TopupTier
  nameKey: PlanNameKey
  /** US dollars, once. */
  priceUsd: number
  credits: number
}

export const TOPUP_TIERS: TopupOption[] = [
  { tier: 'small', nameKey: 'nameSmall', priceUsd: 2.99, credits: 300 },
  { tier: 'medium', nameKey: 'nameMedium', priceUsd: 6.99, credits: 750 },
  { tier: 'large', nameKey: 'nameLarge', priceUsd: 12.99, credits: 1500 },
]

/**
 * Format options for a US-dollar price in a UI language: English drops the
 * decimals of a whole-dollar price ("$0"); Chinese keeps the default format
 * ("US$0.00").
 */
export function usdFormatOptions(
  language: string,
  amount: number
): {
  style: 'currency'
  currency: 'USD'
  minimumFractionDigits: number
  maximumFractionDigits: number
} {
  const whole = language === 'en' && Number.isInteger(amount)
  return {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }
}

// Stripe subscription statuses in which Stripe can still bill the user. Must
// match enx-api/billing/subscription.go, which refuses a second subscription
// checkout for them: the user manages the live one in the billing portal.
const LIVE_SUBSCRIPTION_STATUSES = new Set([
  'active',
  'trialing',
  'past_due',
  'incomplete',
  'unpaid',
])

export function hasLiveSubscription(status: string): boolean {
  return LIVE_SUBSCRIPTION_STATUSES.has(status)
}

export type PlanCardAction = 'subscribe' | 'current' | 'change' | 'portal_home'

// What a tier card offers, from the locally stored subscription (#424). A
// display hint only: the server rechecks eligibility against Stripe. Live
// statuses other than `active` go to the restricted portal on every card, with
// no plan switching (ADR-067).
export function planCardAction(
  status: string,
  plan: string,
  cardPlan: SubscriptionPlan
): PlanCardAction {
  if (!hasLiveSubscription(status)) return 'subscribe'
  if (status !== 'active') return 'portal_home'
  return plan === cardPlan ? 'current' : 'change'
}

const PLAN_NAMES: Record<string, string> = {
  pro: 'Pro',
  'pro-plus': 'Pro+',
  max: 'Max',
}

// Only `active` carries subscriber benefits (ADR-029), so the other live
// statuses name the billing state, never the plan. `trialing` is not a plan
// trial: checkout sets no trial period, and the sign-up trial credits
// (ADR-048) are shown separately.
export function subscriptionStatusLabel(status: string, plan?: string): string {
  const planName = (plan && PLAN_NAMES[plan]) || 'Pro'
  switch (status) {
    case 'active':
      return `${planName} member`
    case 'trialing':
      return 'Subscription starting'
    case 'past_due':
      return 'Subscription past due'
    case 'incomplete':
      return 'Payment incomplete'
    case 'unpaid':
      return 'Subscription unpaid'
    case 'canceled':
      return 'Canceled'
    default:
      return 'Free user'
  }
}

export type SubscriptionBadgeVariant = 'brand' | 'secondary' | 'destructive'

export function subscriptionBadgeVariant(
  status: string
): SubscriptionBadgeVariant {
  switch (status) {
    case 'active':
      return 'brand'
    case 'past_due':
    case 'incomplete':
    case 'unpaid':
      return 'destructive'
    default:
      return 'secondary'
  }
}
