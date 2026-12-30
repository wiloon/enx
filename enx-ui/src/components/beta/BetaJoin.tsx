'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useAuth } from '@/hooks/useAuth'
import { useMe } from '@/hooks/useMe'
import {
  betaJoinReturnPath,
  noticeOfFailure,
  noticeOfPreview,
  type BetaNotice,
} from '@/lib/betaJoin'
import { editionLegal } from '@/lib/legal'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage, type UiLanguage } from '@/lib/uiLanguage'
import { apiService } from '@/services/api'
import type { ApiResponse } from '@/types'
import type { JoinCreditsExpiry } from '@/types/adminBeta'
import type { BetaInviteWithExpiry } from '@/types/betaInvite'

const linkClass =
  'rounded-sm font-medium text-brand underline underline-offset-4 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring'
const pageClass = 'mx-auto w-full max-w-2xl space-y-6 p-4 sm:p-6'

// Notices the visitor can act on again: the invite itself is still fine.
const TRANSIENT: ReadonlySet<BetaNotice> = new Set([
  'retry',
  'deletion_in_progress',
])

type Preview = {
  notice: 'claimable' | BetaNotice
  programName?: string
  credits?: number
  joinCreditsExpiry?: JoinCreditsExpiry
}

// The `expiry` select of benefitCredits: a missing amount or expiry claims
// nothing about expiry.
function expiryChoice(p: Preview): 'never' | 'days' | 'other' {
  if (p.credits === undefined) return 'other'
  return p.joinCreditsExpiry?.kind ?? 'other'
}

function failureNotice(resp: ApiResponse<unknown>): BetaNotice {
  return noticeOfFailure(resp, {
    accountDisabled: apiService.isAccountDisabled(),
  })
}

// One query function for both reads: the signed-in GET and the public preview
// answer the same shape.
function previewLoader(
  fetchInvite: () => Promise<ApiResponse<BetaInviteWithExpiry>>
) {
  return async (): Promise<Preview> => {
    const resp = await fetchInvite()
    if (!resp.success || !resp.data) return { notice: failureNotice(resp) }
    return {
      notice: noticeOfPreview(resp.data.state, resp.data.membershipEndReason),
      programName: resp.data.programName,
      credits: resp.data.credits,
      joinCreditsExpiry: resp.data.joinCreditsExpiry,
    }
  }
}

// Retries are the visitor's: no automatic refetch of an invite.
const QUERY_OPTIONS = {
  retry: false,
  staleTime: Infinity,
  gcTime: 0,
  refetchOnWindowFocus: false,
} as const

// The closed-beta claim page body (ADR-102 Decision 6, ADR-115). Signed out it
// reads the public preview; signed in it reads the signed-in GET only, so the
// two never disagree. Nothing is claimed without a click.
export default function BetaJoin({ token }: { token: string }) {
  const t = useTranslations('BetaJoin')
  const linkCopy = useTranslations('Link')
  const locale = useLocale() as UiLanguage
  const defaultLanguage = currentUiDefaultLanguage()
  const queryClient = useQueryClient()
  const { isLoading, isAuthenticated } = useAuth()
  const { me } = useMe()
  const [claimed, setClaimed] = useState<{
    credits: number
    creditsExpireAt?: number | null
    programName: string
  } | null>(null)
  const [postNotice, setPostNotice] = useState<BetaNotice | null>(null)

  // Opposite `enabled` conditions: exactly one of the two runs.
  const invite = useQuery<Preview>({
    queryKey: ['beta-invite', token],
    queryFn: previewLoader(() => apiService.getBetaInvite(token)),
    enabled: isAuthenticated,
    ...QUERY_OPTIONS,
  })
  const publicPreview = useQuery<Preview>({
    queryKey: ['beta-invite-preview', token],
    queryFn: previewLoader(() => apiService.getBetaInvitePreview(token)),
    enabled: !isLoading && !isAuthenticated,
    ...QUERY_OPTIONS,
  })
  const preview = isAuthenticated ? invite : publicPreview

  const claim = useMutation({
    mutationFn: async () => apiService.claimBetaInvite(token),
    onMutate: () => setPostNotice(null),
    onSuccess: (resp) => {
      if (resp.success && resp.data) {
        setClaimed({
          credits: resp.data.creditsGranted,
          creditsExpireAt: resp.data.creditsExpireAt,
          programName: resp.data.membership.programName,
        })
        queryClient.invalidateQueries({ queryKey: ['me'] })
        return
      }
      setPostNotice(failureNotice(resp))
    },
    onError: () => setPostNotice('retry'),
  })

  const back = encodeURIComponent(betaJoinReturnPath(token))
  const loaded: Preview = preview.data ?? { notice: 'retry' }
  const notice: 'claimable' | BetaNotice =
    postNotice && !TRANSIENT.has(postNotice) ? postNotice : loaded.notice
  // A refusal replaces what the GET said about the program, except a removed
  // membership: the preview name and credits stay, so the page does not jump
  // when Join becomes the notice.
  const known: Preview =
    notice === 'membership_ended'
      ? { ...loaded, notice }
      : notice === loaded.notice
        ? loaded
        : { notice }

  const pending = isLoading || preview.isPending
  if (!pending && claimed !== null) {
    return (
      <main className={pageClass}>
        <Card className="gap-4 border-brand/20 bg-brand/5 px-6">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand">
              <Check aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <h1 className="text-3xl font-semibold tracking-tight">
                {t('joinedTitle')}
              </h1>
              <p className="text-sm wrap-anywhere text-muted-foreground">
                {t('joinedProgram', { program: claimed.programName })}
              </p>
            </div>
          </div>
          <div className="space-y-1 text-muted-foreground">
            <p>
              {t.rich('joined', {
                credits: claimed.credits,
                amount: (content) => (
                  <strong className="text-foreground">{content}</strong>
                ),
              })}
            </p>
            {claimed.creditsExpireAt != null && (
              <p className="text-sm">
                {t('joinedCreditsExpiry', {
                  date: new Intl.DateTimeFormat(locale, {
                    dateStyle: 'long',
                  }).format(claimed.creditsExpireAt * 1000),
                })}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Button asChild variant="brand">
              <Link href="/welcome">{t('setUp')}</Link>
            </Button>
            <AccountLink label={t('viewAccount')} />
          </div>
        </Card>
      </main>
    )
  }

  let action: React.ReactNode
  if (pending) {
    action = (
      <p
        role="status"
        className="flex items-center gap-2 text-muted-foreground"
      >
        <span
          aria-hidden="true"
          className="size-4 animate-spin rounded-full border-2 border-brand/20 border-t-brand motion-reduce:animate-none"
        />
        {t('loading')}
      </p>
    )
  } else if (!isAuthenticated && notice === 'claimable') {
    action = (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button asChild variant="brand">
          <a href={`/sign-up?redirect_url=${back}`}>{t('signUp')}</a>
        </Button>
        <p className="text-muted-foreground">
          {t('existingAccount')}{' '}
          <a href={`/sign-in?redirect_url=${back}`} className={linkClass}>
            {t('signIn')}
          </a>
        </p>
      </div>
    )
  } else if (
    isAuthenticated &&
    (notice === 'claimable' || (postNotice && TRANSIENT.has(postNotice)))
  ) {
    // Still joinable: a transient POST failure keeps the button.
    action = (
      <div className="space-y-3">
        {me?.email && (
          <p className="break-words text-muted-foreground">
            {t('signedInAs', { email: me.email })}
          </p>
        )}
        {postNotice && (
          <p role="alert" className="text-destructive">
            {t(`notice.${postNotice}`)}
          </p>
        )}
        <Button
          variant="brand"
          disabled={claim.isPending}
          onClick={() => claim.mutate()}
        >
          {claim.isPending ? t('joining') : t('join')}
        </Button>
      </div>
    )
  } else {
    // A claimable answer never reaches here; `retry` keeps the types honest.
    const shown = notice === 'claimable' ? 'retry' : notice
    action = (
      <div className="space-y-3">
        <p role="alert">{t(`notice.${shown}`)}</p>
        {shown === 'already_member' && <AccountLink label={t('account')} />}
        {shown === 'membership_ended' && (
          <a
            href={`mailto:${editionLegal().contactEmail}`}
            className={linkClass}
          >
            {t('contactSupport')}
          </a>
        )}
        {TRANSIENT.has(shown) && (
          <Button
            variant="outline"
            disabled={preview.isFetching}
            onClick={() => {
              setPostNotice(null)
              preview.refetch()
            }}
          >
            {t('retryPreview')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <main className={pageClass}>
      <div className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">{t('title')}</h1>
        {pending ? (
          <div aria-hidden="true" className="flex h-7 items-center">
            <span
              data-invite-placeholder
              className="h-4 w-36 rounded bg-muted motion-safe:animate-pulse"
            />
          </div>
        ) : (
          known.programName && (
            <p className="break-words text-sm text-muted-foreground">
              {known.programName}
            </p>
          )
        )}
      </div>
      <div className="space-y-2 text-muted-foreground">
        <p>{t('intro')}</p>
        <p className="text-sm">{t('aiLanguages')}</p>
      </div>
      <section className="space-y-2 rounded-lg bg-brand/5 px-4 py-3 text-sm">
        <h2 className="font-semibold">{t('benefitsHeading')}</h2>
        <ul className="list-disc space-y-1 pl-5 marker:text-brand">
          {pending ? (
            <li aria-hidden="true" className="flex h-5 items-center">
              <span
                data-invite-placeholder
                className="h-3 w-96 max-w-full rounded bg-muted motion-safe:animate-pulse"
              />
            </li>
          ) : (
            <li>
              {t('benefitCredits', {
                amount: known.credits === undefined ? 'unknown' : 'known',
                credits: known.credits ?? 0,
                expiry: expiryChoice(known),
                days:
                  known.joinCreditsExpiry?.kind === 'days'
                    ? known.joinCreditsExpiry.days
                    : 0,
              })}
            </li>
          )}
          <li>{t('benefitFeatures')}</li>
        </ul>
      </section>
      <div className="space-y-4 text-sm">
        <hr className="border-border" />
        {action}
      </div>
      <footer className="space-y-2 text-sm text-muted-foreground">
        <p>{t('supportingBenefits')}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {(
            [
              ['info', '/beta'],
              ['learnMore', '/'],
            ] as const
          ).map(([label, href]) => (
            <a
              key={label}
              href={hrefInUiLanguage(href, locale, defaultLanguage)}
              target="_blank"
              rel="noreferrer"
              className={linkClass}
            >
              {t(label)}
              <span className="sr-only"> {linkCopy('opensInNewTab')}</span>
            </a>
          ))}
        </div>
      </footer>
    </main>
  )
}

// /account sits in the English-only app layout: a plain anchor loads its own
// document with the right <html lang>.
function AccountLink({ label }: { label: string }) {
  return (
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/account" className={linkClass}>
      {label}
    </a>
  )
}
