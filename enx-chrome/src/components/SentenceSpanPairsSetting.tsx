import { useBooleanPreference } from '@/hooks/useBooleanPreference'

// The sentence span pairs switch (ADR-103 Decision 5), stored in the account.
// It sits under the AI word lookup switch, which already says why when nothing
// can be loaded, so this shows nothing without a view of its own: that is also
// the case for a server or cached copy that predates the key.
export default function SentenceSpanPairsSetting() {
  const { state, saving, saveError, setEnabled } =
    useBooleanPreference('sentenceSpanPairs')

  if (state.status === 'loading' || state.status === 'signed-out') return null
  const unavailable = state.status === 'unavailable'
  const view = unavailable ? state.cached : state.view
  if (!view) return null
  const disabled = !view.editable || unavailable || saving

  return (
    <div className="mt-4 space-y-3">
      <label
        className={`flex items-start gap-3 ${
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
        }`}
      >
        <input
          type="checkbox"
          data-testid="sentence-span-pairs-toggle"
          checked={view.effective}
          disabled={disabled}
          onChange={e => setEnabled(e.target.checked)}
          className="mt-1 h-4 w-4 shrink-0 rounded-sm border-border accent-brand focus:ring-brand disabled:cursor-not-allowed"
        />
        <span>
          <span className="block text-sm font-medium text-foreground">
            Highlight matching phrases in sentence translations
          </span>
          <span className="block text-sm text-muted-foreground">
            Hover a phrase in the side panel to see its counterpart; each
            sentence translation uses more credits.
          </span>
        </span>
      </label>
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
    </div>
  )
}
