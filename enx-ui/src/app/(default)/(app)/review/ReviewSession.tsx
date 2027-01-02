'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { useAuthContext } from '@/auth/context'
import PageHeader from '@/components/app/PageHeader'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  answerOutcome,
  REVIEW_RATINGS,
  type ReviewCard,
  type ReviewRating,
  type ReviewSession as Session,
} from '@/lib/review'
import { cn } from '@/lib/utils'
import { apiService } from '@/services/api'

type ActiveSession = { session: Session; index: number; revealed: boolean }

export default function ReviewSession() {
  const { subject } = useAuthContext()
  return subject === null ? null : <Review key={subject} />
}

function Review() {
  const t = useTranslations('Review')
  const [active, setActive] = useState<ActiveSession | 'error' | null>(null)
  const [submission, setSubmission] = useState<'sending' | 'error' | null>(null)
  const inFlight = useRef(false)
  const controller = useRef<AbortController>(null)
  const focusTarget = useRef<HTMLButtonElement>(null)

  const load = useCallback((signal: AbortSignal) => {
    return apiService.getReviewSession(signal).then((response) => {
      if (signal.aborted) return
      setActive(
        response.success && response.data
          ? { session: response.data, index: 0, revealed: false }
          : 'error'
      )
    })
  }, [])

  useEffect(() => {
    const request = new AbortController()
    controller.current = request
    void load(request.signal)
    return () => request.abort()
  }, [load])

  const current = active && active !== 'error' ? active : null
  const session = current?.session
  const limitReached = session?.remaining === 0
  const card =
    current && !limitReached ? current.session.cards[current.index] : undefined
  const revealed = current?.revealed
  const index = current?.index

  useEffect(() => {
    if (revealed || (index ?? 0) > 0) focusTarget.current?.focus()
  }, [revealed, index])

  function reload() {
    if (!controller.current) return
    setActive(null)
    return load(controller.current.signal)
  }

  async function answer(rating: ReviewRating) {
    const signal = controller.current?.signal
    if (!current || !card || !signal || inFlight.current) return
    inFlight.current = true
    setSubmission('sending')
    const response = await apiService.answerReview(card.wordId, rating, signal)
    if (signal.aborted) return
    const accepted = response.success ? response.data : undefined
    const outcome = answerOutcome(
      !!accepted,
      accepted?.remaining,
      response.code
    )
    if (outcome === 'reload') {
      await reload()
    } else if (outcome === 'advance' && accepted) {
      setActive({
        session: {
          ...current.session,
          remaining: accepted.remaining,
          dailyLimit: accepted.dailyLimit,
        },
        index: current.index + 1,
        revealed: false,
      })
    }
    inFlight.current = false
    setSubmission(outcome === 'retry' ? 'error' : null)
  }

  return (
    <div className="container mx-auto max-w-2xl space-y-6 p-6 md:p-8">
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="gap-5 p-6">
        {active === null && <p role="status">{t('loading')}</p>}
        {active === 'error' && (
          <>
            <p role="alert" className="text-destructive">
              {t('loadError')}
            </p>
            <Button variant="brand" className="self-start" onClick={reload}>
              {t('retry')}
            </Button>
          </>
        )}
        {session?.dailyLimit !== undefined &&
          session.remaining !== undefined &&
          !limitReached && (
            <p className="text-sm text-muted-foreground">
              {t('allowance', {
                remaining: session.remaining,
                limit: session.dailyLimit,
              })}
            </p>
          )}
        {current && card && (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t('progress', {
                current: current.index + 1,
                total: current.session.cards.length,
              })}
            </p>
            {current.revealed ? (
              <>
                <h2 className="text-3xl font-semibold">{card.english}</h2>
                <Definition card={card} />
                <div className="grid grid-cols-4 gap-2">
                  {REVIEW_RATINGS.map((rating) => (
                    <Button
                      key={rating}
                      ref={rating === 'again' ? focusTarget : undefined}
                      variant={rating === 'good' ? 'brand' : 'outline'}
                      aria-disabled={submission === 'sending'}
                      className={cn(
                        'focus-visible:ring-brand aria-disabled:opacity-50',
                        rating === 'good' &&
                          'focus-visible:ring-offset-2 focus-visible:ring-offset-background'
                      )}
                      onClick={() => void answer(rating)}
                    >
                      {t(rating)}
                    </Button>
                  ))}
                </div>
                {submission === 'error' && (
                  <p role="alert" className="text-sm text-destructive">
                    {t('answerError')}
                  </p>
                )}
              </>
            ) : (
              <Button
                ref={focusTarget}
                variant="ghost"
                className="h-auto min-h-40 flex-col gap-2 whitespace-normal py-6 hover:bg-brand/5 focus-visible:ring-brand"
                aria-label={t('showWord', { word: card.english })}
                onClick={() => setActive({ ...current, revealed: true })}
              >
                <span className="text-3xl font-semibold">{card.english}</span>
                <span className="text-brand">{t('reveal')}</span>
              </Button>
            )}
          </>
        )}
        {session && !card && (
          <div className="space-y-3">
            <h2 className="text-xl font-semibold">
              {t(
                limitReached
                  ? 'limitTitle'
                  : session.cards.length
                    ? 'complete'
                    : 'empty'
              )}
            </h2>
            {limitReached && (
              <>
                {session.ready > 0 && (
                  <p>{t('waiting', { ready: session.ready })}</p>
                )}
                <p>{t('paidBenefit')}</p>
                <Button asChild variant="brand">
                  <Link href="/pricing">{t('upgrade')}</Link>
                </Button>
              </>
            )}
          </div>
        )}
      </Card>
    </div>
  )
}

function Definition({ card }: { card: ReviewCard }) {
  if (!card.senses?.length) {
    return (
      <div lang="zh" className="space-y-2">
        {card.pronunciation && (
          <p className="text-sm text-muted-foreground">{card.pronunciation}</p>
        )}
        <p className="whitespace-pre-line">{card.chinese}</p>
      </div>
    )
  }

  return (
    <div lang="en" className="space-y-3">
      <div className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
        {card.pronunciationUS && <span>US {card.pronunciationUS}</span>}
        {card.pronunciationUK && <span>UK {card.pronunciationUK}</span>}
      </div>
      <p className="text-sm text-muted-foreground empty:hidden">
        {card.lemmaNote}
      </p>
      <ul className="space-y-2">
        {card.senses.map(({ pos, gloss, example }, index) => (
          <li key={index}>
            <i className="mr-2 text-sm text-muted-foreground empty:hidden">
              {pos}
            </i>
            <span>{gloss}</span>
            <p className="text-sm text-muted-foreground empty:hidden">
              {example}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}
