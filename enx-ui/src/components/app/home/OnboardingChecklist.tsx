'use client'

import { useTranslations } from 'next-intl'
import { ArrowRight, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { homeChecklistSteps } from '@/lib/onboarding'
import { SITE } from '@/lib/site'
import type { ExtensionStatus } from '@/hooks/useExtensionStatus'

// What a brand-new user sees instead of the workbench (ADR-027 decision 1,
// form one). The same steps as /welcome, shortened (ADR-047 Decision 6).
// The steps are done on /welcome, reached through the primary button.
export default function OnboardingChecklist({
  status,
  onDismiss,
  dismissPending,
  dismissFailed,
}: {
  status: ExtensionStatus
  onDismiss?: () => void
  dismissPending: boolean
  dismissFailed: boolean
}) {
  // Home is an English-only page, so these titles resolve in English.
  const t = useTranslations('Onboarding')
  // Until the extension check answers, the install step would flash in or out.
  if (status === 'unknown') return null
  const steps = homeChecklistSteps(status === 'installed')
  const done = steps.filter((step) => step.status === 'done').length

  return (
    <section className="relative rounded-lg border bg-card p-5 text-card-foreground">
      <div
        className={`flex items-baseline justify-between gap-3 ${onDismiss ? 'pr-8' : ''}`}
      >
        <h3 className="text-base font-semibold">Try {SITE.name} in 1 minute</h3>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {done} of {steps.length}
        </span>
      </div>
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute right-3 top-3 size-8 text-muted-foreground focus-visible:ring-brand/60"
          aria-label="Dismiss onboarding checklist"
          title="Dismiss onboarding checklist"
          disabled={dismissPending}
          onClick={onDismiss}
        >
          <X aria-hidden />
        </Button>
      )}
      <p className="mt-1 text-sm text-muted-foreground">
        Read a short sample article and look up your first word.
      </p>

      <ol role="list" className="mt-4 space-y-3">
        {steps.map((step, i) => {
          const isDone = step.status === 'done'
          return (
            <li key={step.id} className="flex items-center gap-3 text-sm">
              <span
                aria-hidden
                className={
                  isDone
                    ? 'flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground'
                    : 'flex size-6 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand'
                }
              >
                {isDone ? <Check className="size-3.5" /> : i + 1}
              </span>
              <span className={isDone ? 'text-muted-foreground' : undefined}>
                {isDone && <span className="sr-only">Done: </span>}
                {t(step.titleKey, { site: SITE.name })}
              </span>
            </li>
          )
        })}
      </ol>

      <Button asChild variant="brand" className="mt-5">
        {/* /welcome follows the UI language choice: a plain anchor loads
            its own document, with the right <html lang>. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/welcome">
          Start with a sample article
          <ArrowRight aria-hidden />
        </a>
      </Button>
      {dismissFailed && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Could not dismiss the checklist. Please try again.
        </p>
      )}
    </section>
  )
}
