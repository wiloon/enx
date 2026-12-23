/**
 * Popup stats card (ADR-126): words read this week, words saved, and a
 * credit notice only when credits are running low. Fixed height so filling
 * in numbers (and the notice) does not shift the learning-mode switch.
 */

import { approximateWords } from '@/lib/approximateWords'
import { creditNotice } from '@/lib/creditNotice'
import type { PopupSummary } from '@/lib/popupSummary'
import { config } from '@/config/env'

const figureLinkClass =
  'flex min-w-0 flex-col gap-1 rounded-md px-1 transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-brand'
const figureClass =
  'block truncate text-sm font-semibold leading-tight text-foreground tabular-nums'
const labelClass =
  'block truncate text-[0.625rem] leading-tight text-muted-foreground @max-[18rem]:whitespace-normal'

interface PopupStatsCardProps {
  /** null while the GET_POPUP_SUMMARY reply is outstanding. */
  summary: PopupSummary | null
  /** Injected clock for creditNotice; defaults to now. */
  now?: Date
}

function formatExact(n: number): string {
  return n.toLocaleString('en-US')
}

export default function PopupStatsCard({
  summary,
  now = new Date(),
}: PopupStatsCardProps) {
  const base = config.frontendBaseUrl
  const stats = summary?.stats ?? null
  const billing = summary?.billing ?? null
  const notice = billing ? creditNotice(billing, now) : null

  const wordsReadDisplay = stats
    ? approximateWords(stats.wordsReadThisWeek)
    : '—'
  const wordsReadLabel = stats
    ? `About ${approximateWords(stats.wordsReadThisWeek)} words read this week (estimated from reading position)`
    : 'Words read this week'
  const vocabDisplay = stats ? formatExact(stats.vocabTotal) : '—'
  const vocabLabel = stats
    ? `${formatExact(stats.vocabTotal)} words saved`
    : 'Words saved'

  return (
    <div
      data-testid="popup-stats-card"
      className="@container rounded-xl bg-background px-2 shadow-xs ring-1 ring-border"
    >
      {/* Reserve the notice space at every text size, centering the figures
          when no notice is needed (ADR-126 Decision 4). */}
      <div className="flex h-[3.875rem] flex-col justify-center gap-1 @max-[18rem]:h-24">
        <div className="grid grid-cols-2 gap-1">
          <a
            href={`${base}/stats`}
            target="_blank"
            rel="noopener noreferrer"
            title={wordsReadLabel}
            aria-label={wordsReadLabel}
            className={figureLinkClass}
          >
            <span className={figureClass}>{wordsReadDisplay}</span>
            <span className={labelClass}>words read this week</span>
          </a>
          <a
            href={`${base}/words`}
            target="_blank"
            rel="noopener noreferrer"
            title={vocabLabel}
            aria-label={vocabLabel}
            className={figureLinkClass}
          >
            <span className={figureClass}>{vocabDisplay}</span>
            <span className={labelClass}>
              words saved
              {stats ? (
                <span className="text-muted-foreground/80">
                  {' '}
                  · {formatExact(stats.vocabMastered)} mastered
                </span>
              ) : null}
            </span>
          </a>
        </div>

        {notice ? (
          <a
            href={`${base}${notice.href}`}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="popup-stats-credit-notice"
            className="block px-1 text-[0.625rem] font-medium leading-3 text-warning-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brand"
          >
            {notice.text}
          </a>
        ) : null}
      </div>
    </div>
  )
}
