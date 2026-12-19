'use client'

import { useTranslations } from 'next-intl'
import { useQuery } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import type { JoinCreditsExpiry } from '@/types/adminBeta'

// The join-credits sentence of /beta. Only an invite knows the amount, so the
// amount shows only for a link the visitor could still join through; every
// other case (no invite, loading, failure, any other state) shows the
// no-amount sentence and never an error (ADR-115).
export default function BetaCredits({ token }: { token?: string }) {
  return token ? <InviteCredits token={token} /> : <Credits />
}

function Credits({
  amount,
  expiry,
}: {
  amount?: number
  expiry?: JoinCreditsExpiry
}) {
  const t = useTranslations('Beta')
  let text: string
  if (amount === undefined) text = t('getCredits')
  else if (expiry?.kind === 'never')
    text = t('getCreditsAmountNever', { credits: amount })
  else if (expiry?.kind === 'days' && expiry.days !== undefined)
    text = t('getCreditsAmountExpiring', { credits: amount, days: expiry.days })
  else text = t('getCreditsAmount', { credits: amount })
  return <p className="leading-relaxed">{text}</p>
}

function InviteCredits({ token }: { token: string }) {
  const { data } = useQuery({
    queryKey: ['beta-credits-preview', token],
    queryFn: () => apiService.getBetaInvitePreview(token),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const preview = data?.success ? data.data : undefined
  const amount =
    preview?.state === 'claimable' && typeof preview.credits === 'number'
      ? preview.credits
      : undefined
  return <Credits amount={amount} expiry={preview?.joinCreditsExpiry} />
}
