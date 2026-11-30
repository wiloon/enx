import { cn } from '@/lib/utils'
import type { ExplanationLanguage } from '@/types'

const options: { value: ExplanationLanguage; label: string }[] = [
  { value: 'zh-Hans', label: '中' },
  { value: 'en', label: 'EN' },
]

// Re-reads the shown word in another explanation language, for this visit only
// (ADR-103 Decision 1). Buttons rather than radios: neither may be selected,
// and then either can be chosen.
export default function ExplanationLanguageSwitch({
  value,
  disabled,
  onChange,
}: {
  value?: ExplanationLanguage
  disabled: boolean
  onChange: (value: ExplanationLanguage) => void
}) {
  return (
    <div className="flex justify-end">
      <div
        role="group"
        aria-label="Explanation language"
        title="Explanation language"
        className={cn(
          'inline-flex gap-0.5 rounded-lg border border-brand/40 p-0.5',
          disabled && 'border-input opacity-50'
        )}
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'min-w-11 rounded-md px-3 py-1 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed',
              value === option.value
                ? 'bg-brand text-brand-foreground enabled:active:brightness-90'
                : 'text-muted-foreground enabled:hover:bg-brand/10 enabled:hover:text-brand enabled:active:bg-brand/20'
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}
