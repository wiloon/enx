// The Options controls for the saved explanation language and switch visibility.

import { useOptionsPreferences } from '@/options/useOptionsPreferences'
import { config } from '@/config/env'
import {
  EXPLANATION_LANGUAGE_HELP_PATH,
  helpArticleUrl,
} from '@/lib/helpArticles'
import {
  EXPLANATION_LANGUAGES,
  explanationLanguageControl,
  explanationLanguageSwitchControl,
  SAVE_FAILED_MESSAGE,
} from '@/lib/explanationLanguage'

export default function ExplanationLanguageSetting() {
  const { state: snapshot, saves, save } = useOptionsPreferences()
  const status = saves.explanations
  const state = {
    ...snapshot,
    saving: status && 'pending' in status ? status.pending : null,
    saveFailed: !!status && 'error' in status,
  }
  const control = explanationLanguageControl(state)
  const switchControl = explanationLanguageSwitchControl(state)
  const choose = (value: string) => {
    if (control && !control.disabled && control.selected !== value) {
      void save('explanations', { explanationLanguage: value })
    }
  }
  const chooseSwitch = (checked: boolean) => {
    if (switchControl && !switchControl.disabled && switchControl.checked !== checked) {
      void save('explanations', { explanationLanguageSwitch: checked })
    }
  }
  const { read, preferences } = state

  // Nothing to set: an older server (or cache) without the preference.
  if (read === 'ready' && !control && !switchControl) return null

  const note = (() => {
    if (read === 'loading' && !control && !switchControl) return 'Loading...'
    if (read === 'signed-out') {
      return 'Sign in from the Catglish toolbar popup to manage this setting.'
    }
    if (read !== 'unavailable') return null
    if (control || switchControl) {
      return "Couldn't reach the server, so this is the last value it gave this device and can't be changed right now."
    }
    // A cached copy without the preference: nothing to show or to report.
    if (preferences) return null
    return "Couldn't load this setting. Check that the API is reachable (see Current Environment above), then reload this page."
  })()

  if (!control && !switchControl && !note) return null

  return (
    <div className="bg-background rounded-lg shadow-lg p-6 mb-6">
      <h2 className="text-xl font-semibold mb-4 text-foreground">
        Explanations
      </h2>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {control && (
          <label className="flex flex-wrap items-center gap-3 text-sm font-medium text-foreground">
            <span>Explanation language</span>
            <select
              value={control.selected ?? ''}
              disabled={control.disabled}
              onChange={event => choose(event.target.value)}
              className="max-w-full rounded-md border border-border bg-background px-3 py-2 font-normal text-foreground enabled:hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:opacity-60"
            >
              {/* A value this version doesn't know selects no language. */}
              {control.selected === null && <option value="" disabled />}
              {EXPLANATION_LANGUAGES.map(({ value, name }) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {switchControl && (
          <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground has-disabled:opacity-60">
            <input
              type="checkbox"
              checked={switchControl.checked}
              disabled={switchControl.disabled}
              onChange={event => chooseSwitch(event.target.checked)}
              className="h-4 w-4 shrink-0 accent-brand enabled:hover:brightness-90 enabled:active:brightness-75 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:cursor-not-allowed"
            />
            <span>Show explanation language switches</span>
          </label>
        )}
      </div>
      {note && (
        <p
          className={`mt-2 text-sm ${
            read === 'unavailable' && !preferences
              ? 'text-destructive'
              : 'text-muted-foreground'
          }`}
        >
          {note}
        </p>
      )}
      <p className="mt-2 text-sm">
        <a
          href={helpArticleUrl(
            config.frontendBaseUrl,
            EXPLANATION_LANGUAGE_HELP_PATH
          )}
          target="_blank"
          rel="noreferrer"
          className="rounded-sm text-brand underline hover:text-brand/80 active:text-brand/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
        >
          How explanation languages work
        </a>
      </p>
      {state.saveFailed && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {SAVE_FAILED_MESSAGE}
        </p>
      )}
    </div>
  )
}
