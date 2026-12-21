'use client'

import Link from 'next/link'
import { currentEdition } from '@/lib/runtimeEnv'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { apiService } from '@/services/api'
import { betaSummary, totalCredits, trialSummary } from '@/lib/credits'
import { subscriptionStatusLabel } from '@/lib/plans'
import { SITE } from '@/lib/site'
import { tileClass } from './tile'
import { unwrap } from '@/lib/apiResult'

// Plan + credit balance (ADR-027 decision 10). The remaining free-lookup
// allowance belongs on this card too, but it only becomes computable for
// every user once ADR-029 lands, so it is not rendered yet.
export default function PlanCard({ subject }: { subject: string }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['billing-me', subject],
    queryFn: async () => {
      const resp = await apiService.getBillingMe()
      return unwrap(resp, 'Failed to load billing')
    },
  })

  if (isLoading) {
    return (
      <div
        className="h-24 animate-pulse rounded-lg border bg-muted"
        aria-hidden
      />
    )
  }

  // Billing is not load-bearing for Home; if it fails, the card disappears.
  if (isError || !data) return null

  const { subscription, credits } = data
  const total = totalCredits(credits)
  const trial = trialSummary(credits)
  const beta = betaSummary(credits)

  const china = currentEdition() === 'cn'
  const content = (
    <>
      <span className="flex items-center gap-2 text-sm font-semibold">
        {SITE.name} ·{' '}
        {subscriptionStatusLabel(subscription.status, subscription.plan)}
        {!china && (
          <ChevronRight
            aria-hidden
            className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
          />
        )}
      </span>
      <span className="mt-2 text-2xl font-semibold tabular-nums">
        {total.toLocaleString()}
        <span className="ml-1 text-sm font-normal text-muted-foreground">
          credits
        </span>
      </span>
      {/* The two pools expire under different rules, so a lone total would
          look like credits vanished when the subscription pool resets. */}
      <span className="mt-1 text-xs text-muted-foreground">
        {credits.subscriptionBalance.toLocaleString()} from plan ·{' '}
        {credits.topupBalance.toLocaleString()} topped up
      </span>
      {trial && (
        <span className="mt-1 text-xs text-muted-foreground">{trial}</span>
      )}
      {beta && (
        <span className="mt-1 text-xs text-muted-foreground">{beta}</span>
      )}
    </>
  )
  return china ? (
    <div className={tileClass}>{content}</div>
  ) : (
    <Link href="/billing" className={tileClass}>
      {content}
    </Link>
  )
}
