import type { BillingCredits } from '@/types'

// Everything the user can spend right now: both paid pools plus the sign-up
// trial and the beta pool, which the API already reports as 0 once they have
// expired (ADR-048, ADR-123). An older API without the beta fields counts as 0.
export function totalCredits(credits: BillingCredits): number {
  return (
    credits.subscriptionBalance +
    credits.topupBalance +
    credits.trialBalance +
    (credits.betaBalance ?? 0)
  )
}

// "100 trial credits · expires Oct 15", or null when there is nothing left of
// the pool to mention.
function poolSummary(
  name: string,
  balance: number,
  expiresAt: number | null | undefined,
  now: Date
): string | null {
  if (balance <= 0 || expiresAt == null) return null
  const expires = new Date(expiresAt * 1000)
  if (expires <= now) return null
  const date = expires.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
  return `${balance.toLocaleString('en-US')} ${name} credits · expires ${date}`
}

export function trialSummary(
  credits: BillingCredits,
  now: Date = new Date()
): string | null {
  return poolSummary('trial', credits.trialBalance, credits.trialExpiresAt, now)
}

export function betaSummary(
  credits: BillingCredits,
  now: Date = new Date()
): string | null {
  return poolSummary(
    'beta',
    credits.betaBalance ?? 0,
    credits.betaExpiresAt,
    now
  )
}
