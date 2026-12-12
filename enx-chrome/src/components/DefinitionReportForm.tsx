import { browserName, type BrowserIdentity } from '@/lib/browserName'
import {
  buildDefinitionSubmission,
  canSendDefinitionReport,
  type DefinitionReportCategory,
} from '@/lib/definitionFeedback'
import {
  clampFeedbackText,
  feedbackRemaining,
  sendFeedback,
  type PageFeedbackContext,
} from '@/lib/feedback'
import { sendToBackground } from '@/lib/messaging'
import { sanitizePageUrl } from '@/lib/pageReport'
import type { Sense, WordData } from '@/types'
import { ArrowLeftIcon } from '@heroicons/react/20/solid'
import { useId, useRef, useState } from 'react'

const CATEGORIES: { value: DefinitionReportCategory; label: string }[] = [
  { value: 'wrong_meaning', label: 'The meaning is wrong or missing' },
  { value: 'wrong_language', label: 'The explanation is in the wrong language' },
  { value: 'other', label: 'Something else' },
]

// "Report a problem" in the word popover (ADR-076 Decision 9): replaces the
// popover's content in place. `senses` is the snapshot taken when the form
// opened: the senses that were on screen.
export default function DefinitionReportForm({
  word,
  senses,
  getPageContext,
  onBack,
  onSent,
}: {
  word: WordData
  senses: Sense[]
  getPageContext: () => Promise<PageFeedbackContext>
  onBack: () => void
  onSent: () => void
}) {
  const [category, setCategory] = useState<DefinitionReportCategory>()
  const [text, setText] = useState('')
  const [url, setUrl] = useState(() => sanitizePageUrl(location.href) ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  // State lags a click; the ref stops a second one in the same tick.
  const inFlight = useRef(false)
  const urlId = useId()

  const canSend = canSendDefinitionReport({ category, text })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (inFlight.current || !canSend) return
    inFlight.current = true
    setPending(true)
    setError(undefined)
    try {
      const submission = buildDefinitionSubmission({
        word,
        senses,
        category,
        text,
        url,
        appVersion: chrome.runtime.getManifest?.().version ?? '',
        browser: browserName(navigator as unknown as BrowserIdentity),
        page: await getPageContext(),
      })
      const outcome = await sendFeedback(message => sendToBackground(message), {
        ...submission,
      })
      if (outcome.sent) onSent()
      else setError(outcome.message)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return (
    <div data-testid="definition-report-form" className="space-y-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-brand"
        >
          <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
        </button>
        <h4 className="text-sm font-semibold text-foreground">
          Report a problem
        </h4>
      </div>
      <form className="space-y-2" onSubmit={submit}>
        <fieldset disabled={pending} className="space-y-1">
          <legend className="sr-only">What is wrong</legend>
          {CATEGORIES.map(({ value, label }) => (
            <label
              key={value}
              className="flex items-center gap-2 text-xs text-foreground"
            >
              <input
                type="radio"
                name="definition-report-category"
                checked={category === value}
                onChange={() => setCategory(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <div className="rounded-lg border border-border bg-card focus-within:ring-2 focus-within:ring-brand">
          <textarea
            aria-label="Tell us more (optional)"
            placeholder="Tell us more (optional)"
            value={text}
            onChange={e => setText(clampFeedbackText(e.target.value))}
            disabled={pending}
            rows={2}
            className="block max-h-20 w-full resize-none border-0 bg-transparent px-2 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          <div className="px-2 pb-1 text-right text-[11px] text-muted-foreground">
            <span aria-live="polite">
              {feedbackRemaining(text).toLocaleString('en-US')} characters left
            </span>
          </div>
        </div>
        <div className="space-y-0.5">
          <label
            htmlFor={urlId}
            className="block text-[11px] font-medium text-foreground"
          >
            Page URL
          </label>
          <input
            id={urlId}
            type="text"
            value={url}
            onChange={e => setUrl(e.target.value)}
            disabled={pending}
            placeholder="No page"
            className="block w-full rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-brand"
          />
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canSend || pending}
            className="rounded-lg bg-brand px-3 py-1 text-xs font-medium text-brand-foreground hover:bg-brand/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>
    </div>
  )
}
