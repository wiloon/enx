'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuth } from '@/hooks/useAuth'
import {
  betaJoinReturnPath,
  noticeOfFailure,
  noticeOfPreview,
  type BetaNotice,
} from '@/lib/betaJoin'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage, type UiLanguage } from '@/lib/uiLanguage'
import { apiService } from '@/services/api'
import type { ApiResponse } from '@/types'

const linkClass =
  'rounded-sm font-medium text-brand underline underline-offset-4 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring'

// Notices the visitor can act on again: the invite itself is still fine.
const TRANSIENT: ReadonlySet<BetaNotice> = new Set([
  'retry',
  'deletion_in_progress',
])

type Preview = {
  notice: 'claimable' | BetaNotice
  programName?: string
  credits?: number
}

function failureNotice(resp: ApiResponse<unknown>): BetaNotice {
  return noticeOfFailure(resp, {
    accountDisabled: apiService.isAccountDisabled(),
  })
}

// The closed-beta claim page body (ADR-102 Decision 6). Nothing about the
// invite is fetched until Clerk says the visitor is signed in.
export default function BetaJoin({ token }: { token: string }) {
  const t = useTranslations('BetaJoin')
  const locale = useLocale() as UiLanguage
  const queryClient = useQueryClient()
  const { isLoading, isAuthenticated } = useAuth()
  const [claimed, setClaimed] = useState<number | null>(null)
  const [postNotice, setPostNotice] = useState<BetaNotice | null>(null)

  const preview = useQuery<Preview>({
    queryKey: ['beta-invite', token],
    queryFn: async () => {
      const resp = await apiService.getBetaInvite(token)
      if (!resp.success || !resp.data) return { notice: failureNotice(resp) }
      return {
        notice: noticeOfPreview(resp.data.state),
        programName: resp.data.programName,
        credits: resp.data.credits,
      }
    },
    enabled: isAuthenticated,
    // Retries are the visitor's: no automatic refetch of an invite.
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })

  const claim = useMutation({
    mutationFn: async () => apiService.claimBetaInvite(token),
    onMutate: () => setPostNotice(null),
    onSuccess: (resp) => {
      if (resp.success && resp.data) {
        setClaimed(resp.data.creditsGranted)
        queryClient.invalidateQueries({ queryKey: ['me'] })
        return
      }
      setPostNotice(failureNotice(resp))
    },
    onError: () => setPostNotice('retry'),
  })

  const back = encodeURIComponent(betaJoinReturnPath(token))

  let body: React.ReactNode
  if (isLoading || (isAuthenticated && preview.isPending)) {
    body = <p className="text-muted-foreground">{t('loading')}</p>
  } else if (!isAuthenticated) {
    body = (
      <div className="space-y-3 text-sm">
        <p className="text-muted-foreground">{t('signedOutIntro')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="brand">
            <a href={`/sign-up?redirect_url=${back}`}>{t('signUp')}</a>
          </Button>
          <a href={`/sign-in?redirect_url=${back}`} className={linkClass}>
            {t('signIn')}
          </a>
        </div>
      </div>
    )
  } else if (claimed !== null) {
    body = (
      <div className="space-y-3 text-sm">
        <p className="font-medium">{t('joinedTitle')}</p>
        <p className="text-muted-foreground">
          {t('joined', { credits: claimed })}
        </p>
        <AccountLink label={t('account')} />
      </div>
    )
  } else {
    const preview_ = preview.data ?? { notice: 'retry' as const }
    const notice: 'claimable' | BetaNotice =
      postNotice && !TRANSIENT.has(postNotice) ? postNotice : preview_.notice
    if (notice === 'claimable' || (postNotice && TRANSIENT.has(postNotice))) {
      // Still joinable: a transient POST failure keeps the button.
      body = (
        <div className="space-y-4 text-sm">
          <div className="space-y-1">
            <p className="break-words text-lg font-semibold">
              {preview_.programName}
            </p>
            <p className="text-muted-foreground">
              {t('reward', { credits: preview_.credits ?? 0 })}
            </p>
            <a
              href={hrefInUiLanguage(
                '/beta',
                locale,
                currentUiDefaultLanguage()
              )}
              className={linkClass}
            >
              {t('info')}
            </a>
          </div>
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
      body = (
        <div className="space-y-3 text-sm">
          <p role="alert">{t(`notice.${notice}`)}</p>
          {notice === 'already_member' && <AccountLink label={t('account')} />}
          {TRANSIENT.has(notice) && (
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
  }

  return (
    <main className="mx-auto w-full max-w-md p-4 sm:p-6">
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={1}>
            {t('title')}
          </CardTitle>
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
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
