'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import PriceCard from '@/components/site/PriceCard'
import { betaSummary, trialSummary } from '@/lib/credits'
import { apiService, SubscriptionPlan, TopupTier } from '@/services/api'
import { usePlanPresentation } from '@/components/site/usePlanPresentation'
import {
  hasLiveSubscription,
  planCardAction,
  subscriptionBadgeVariant,
  subscriptionStatusLabel,
} from '@/lib/plans'
import BillingSupportForm from '@/components/app/BillingSupportForm'
import PlanChangeButton from '@/components/app/PlanChangeButton'
import PageHeader from '@/components/app/PageHeader'
import { unwrap } from '@/lib/apiResult'

type BillingTab = 'subscription' | 'topup'

const TABS: { id: BillingTab; label: string }[] = [
  { id: 'subscription', label: 'Monthly subscription' },
  { id: 'topup', label: 'One-time credits' },
]

export default function BillingPage() {
  const plans = usePlanPresentation()
  const [tab, setTab] = useState<BillingTab>('subscription')
  // Tracks which button (if any) triggered a checkout/portal redirect, so
  // only that button shows "Redirecting..." and every button disables while a
  // redirect is in flight (avoids a second click firing a second Checkout
  // Session before the page navigates away).
  const [redirecting, setRedirecting] = useState<string | null>(null)
  const [conflictId, setConflictId] = useState<string | null>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)

  const { data, isLoading, error } = useQuery({
    queryKey: ['billing-me'],
    queryFn: async () => {
      const resp = await apiService.getBillingMe()
      return unwrap(resp, 'Failed to load billing status')
    },
  })

  const goToCheckout = async (
    key: string,
    request: () => ReturnType<typeof apiService.createSubscriptionCheckout>
  ) => {
    setCheckoutError(null)
    setRedirecting(key)
    const resp = await request()
    if (resp.success && resp.data?.url) {
      window.location.assign(resp.data.url)
      return
    }
    setCheckoutError(
      resp.error || 'Could not start checkout. Please try again later.'
    )
    setRedirecting(null)
  }

  const handleSubscribe = (plan: SubscriptionPlan) =>
    goToCheckout(`subscription-${plan}`, async () => {
      const resp = await apiService.createSubscriptionCheckout(plan)
      if (
        !resp.success &&
        resp.status === 409 &&
        resp.reason === 'subscription_conflict'
      ) {
        setConflictId(resp.subscriptionId || null)
      }
      return resp
    })

  const handleTopup = (tier: TopupTier) =>
    goToCheckout(`topup-${tier}`, () => apiService.createTopupCheckout(tier))

  const handleManageBilling = () =>
    goToCheckout('portal', () => apiService.createPortalSession())

  const status = data?.subscription.status ?? 'none'
  const isSubscribed = hasLiveSubscription(status)
  const badgeVariant = subscriptionBadgeVariant(status)

  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-6 md:p-8">
      <PageHeader
        title="Billing"
        description="Your subscription and credit balance."
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Current status
            {!isLoading && !error && (
              <Badge variant={badgeVariant}>
                {subscriptionStatusLabel(status, data?.subscription.plan)}
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {isLoading && <p className="text-muted-foreground">Loading...</p>}
          {error && (
            <p className="text-destructive">
              {error instanceof Error
                ? error.message
                : 'Failed to load billing status'}
            </p>
          )}
          {data && (
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-muted-foreground">
                  Subscription credit balance
                </div>
                <div className="text-lg font-medium">
                  {data.credits.subscriptionBalance}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">
                  Top-up credit balance
                </div>
                <div className="text-lg font-medium">
                  {data.credits.topupBalance}
                </div>
              </div>
              {trialSummary(data.credits) && (
                <div className="col-span-2 text-muted-foreground">
                  {trialSummary(data.credits)}
                </div>
              )}
              {betaSummary(data.credits) && (
                <div className="col-span-2 text-muted-foreground">
                  {betaSummary(data.credits)}
                </div>
              )}
              <div className="col-span-2">
                <Link
                  href="/billing/history"
                  className="inline-flex items-center gap-1 font-medium text-brand hover:underline focus-visible:underline focus-visible:outline-none"
                >
                  Credit history
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}
        </CardContent>
        {isSubscribed && (
          <CardFooter>
            <Button
              variant="outline"
              onClick={handleManageBilling}
              disabled={redirecting !== null}
            >
              {redirecting === 'portal'
                ? 'Redirecting...'
                : 'Manage subscription / billing'}
            </Button>
          </CardFooter>
        )}
      </Card>

      {checkoutError && (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {checkoutError}
        </div>
      )}

      {conflictId && (
        <BillingSupportForm key={conflictId} subscriptionId={conflictId} />
      )}

      <div
        role="tablist"
        aria-label="Billing options"
        className="inline-flex rounded-lg bg-muted p-1"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`billing-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`billing-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`rounded-md px-4 py-1.5 text-sm font-medium transition-all active:scale-[0.97] motion-reduce:active:scale-100 ${
              tab === t.id
                ? 'bg-background text-brand shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'subscription' && (
        <section
          role="tabpanel"
          id="billing-panel-subscription"
          aria-labelledby="billing-tab-subscription"
          className="space-y-3"
        >
          <p className="text-sm text-muted-foreground">
            {plans.rules.subscriptionCredits} {plans.rules.creditCost}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {plans.subscriptionPlans.map((card) => {
              const option = card.option
              const action = planCardAction(
                status,
                data?.subscription.plan ?? '',
                option.plan
              )
              return (
                <PriceCard
                  key={option.plan}
                  name={card.name}
                  priceLabel={card.priceLabel}
                  creditsLabel={card.creditsLabel}
                  features={card.features}
                  action={
                    action === 'change' ? (
                      <PlanChangeButton
                        plan={option.plan}
                        onNeedsSupport={(id) => setConflictId(id || null)}
                      />
                    ) : (
                      <Button
                        className="w-full active:scale-[0.97]"
                        variant={action === 'portal_home' ? 'outline' : 'brand'}
                        onClick={() =>
                          action === 'portal_home'
                            ? handleManageBilling()
                            : handleSubscribe(option.plan)
                        }
                        disabled={action === 'current' || redirecting !== null}
                      >
                        {action === 'current'
                          ? 'Current plan'
                          : redirecting === `subscription-${option.plan}` ||
                              (action === 'portal_home' &&
                                redirecting === 'portal')
                            ? 'Redirecting...'
                            : action === 'portal_home'
                              ? 'Manage subscription'
                              : 'Subscribe'}
                      </Button>
                    )
                  }
                />
              )
            })}
          </div>
        </section>
      )}

      {tab === 'topup' && (
        <section
          role="tabpanel"
          id="billing-panel-topup"
          aria-labelledby="billing-tab-topup"
          className="space-y-3"
        >
          <p className="text-sm text-muted-foreground">
            {plans.rules.topupCredits}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {plans.topupTiers.map(
              ({ option, name, priceLabel, creditsLabel }) => (
                <PriceCard
                  key={option.tier}
                  name={name}
                  priceLabel={priceLabel}
                  creditsLabel={creditsLabel}
                  action={
                    <Button
                      className="w-full"
                      variant="outline"
                      onClick={() => handleTopup(option.tier)}
                      disabled={redirecting !== null}
                    >
                      {redirecting === `topup-${option.tier}`
                        ? 'Redirecting...'
                        : 'Buy'}
                    </Button>
                  }
                />
              )
            )}
          </div>
        </section>
      )}
    </div>
  )
}
