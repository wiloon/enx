import { useState } from 'react'
import type { ExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import { EXPLANATION_LANGUAGES } from '@/lib/explanationLanguage'

// The word popover's 中 / EN switch (ADR-129): re-reads the open word in the
// chosen language and saves nothing. The pressed button is the language of the
// definition on screen; both are disabled only while a re-read is in flight.
// Rendered into the header row.
export default function ExplanationLanguageSwitch({
  shown,
  onChoose,
  disabled = false,
}: {
  // The language of the definition on screen; null while none shows.
  shown: ExplanationLanguage | null
  // Held off from outside, e.g. while an anonymous lookup is pending.
  disabled?: boolean
  onChoose: (language: ExplanationLanguage) => Promise<void> | void
}) {
  const [rereading, setRereading] = useState(false)

  const choose = (language: ExplanationLanguage) => {
    if (rereading || language === shown) return
    setRereading(true)
    void Promise.resolve(onChoose(language)).finally(() => setRereading(false))
  }

  return (
    <div
      role="group"
      aria-label="Explanation language"
      className="inline-flex shrink-0 rounded-sm border border-brand/40"
    >
      {EXPLANATION_LANGUAGES.map(({ value, mark, name }) => {
        const selected = shown === value
        return (
          <button
            key={value}
            type="button"
            aria-label={name}
            aria-pressed={selected}
            title={`Explanation language: ${name}`}
            disabled={rereading || disabled}
            onClick={() => choose(value)}
            className={`min-w-7 px-1.5 py-1 text-xs font-medium leading-none first:rounded-l-[3px] last:rounded-r-[3px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-default disabled:opacity-60 ${
              selected
                ? 'bg-brand text-brand-foreground'
                : 'text-brand enabled:hover:bg-brand-muted enabled:active:bg-brand/20'
            }`}
          >
            {mark}
          </button>
        )
      })}
    </div>
  )
}
