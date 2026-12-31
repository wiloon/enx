'use client'

import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { apiService } from '@/services/api'
import { useSavePreference } from '@/hooks/useSavePreference'
import { PREFERENCES_KEY } from '@/lib/preferences'
import { AppDestinations } from '../../../../../messages/en.json'
import PageHeader from '@/components/app/PageHeader'
import DeleteAccountCard from '@/components/app/DeleteAccountCard'
import ThemeSwitch from '@/components/site/ThemeSwitch'
import { currentEdition, themeSwitchEnabled } from '@/lib/runtimeEnv'
import { unwrap } from '@/lib/apiResult'
import {
  EXPLANATION_LANGUAGES,
  SAVE_FAILED_MESSAGE,
  selectedExplanationLanguage,
} from '@/lib/explanationLanguage'

// Settings that live on the server (ADR-044), so the Chrome extension shows
// the same values: the explanation language (ADR-146, ADR-148) and the AI fallback for
// words the dictionaries don't have (ADR-045).
export default function SettingsPage() {
  const t = useTranslations('Settings')
  const switchingEnabled = themeSwitchEnabled()

  const { data, isLoading, error } = useQuery({
    queryKey: PREFERENCES_KEY,
    queryFn: async () => {
      const resp = await apiService.getPreferences()
      return unwrap(resp, 'Failed to load settings')
    },
  })

  const save = useSavePreference('aiWordFallback', { refetchOnError: true })
  const saveLanguage = useSavePreference('explanationLanguage', {
    refetchOnError: true,
  })
  const saveSwitch = useSavePreference('explanationLanguageSwitch')

  const languageSwitch = data?.explanationLanguageSwitch
  // Missing when the server predates the preference: no dropdown then.
  const language = data?.explanationLanguage
  const aiFallback = data?.aiWordFallback
  // While a save is in flight show the value being saved, so the switch
  // responds immediately; it settles on the server's answer.
  const checked = save.isPending
    ? (save.variables ?? false)
    : (aiFallback?.effective ?? false)

  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-6 md:p-8">
      <PageHeader title={AppDestinations.settings} />

      {(language || languageSwitch) && (
        <Card>
          <CardHeader>
            <CardTitle>Explanations</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              {language && (
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="explanation-language">
                    Explanation language
                  </Label>
                  <select
                    id="explanation-language"
                    value={selectedExplanationLanguage(
                      language,
                      saveLanguage.isPending ? saveLanguage.variables : null
                    )}
                    disabled={!language.editable || saveLanguage.isPending}
                    onChange={(e) => saveLanguage.mutate(e.target.value)}
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground enabled:hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:opacity-50"
                  >
                    {selectedExplanationLanguage(language, null) === '' && (
                      <option value="" disabled />
                    )}
                    {EXPLANATION_LANGUAGES.map(({ value, name }) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {languageSwitch && (
                <div className="flex items-center gap-3">
                  <Label htmlFor="explanation-language-switch">
                    {t('explanationLanguageSwitch')}
                  </Label>
                  <Switch
                    id="explanation-language-switch"
                    checked={
                      saveSwitch.isPending
                        ? saveSwitch.variables
                        : languageSwitch.effective === true
                    }
                    disabled={!languageSwitch.editable || saveSwitch.isPending}
                    onCheckedChange={saveSwitch.mutate}
                  />
                </div>
              )}
            </div>
            {saveSwitch.isError && (
              <p role="alert" className="text-sm text-destructive">
                {t('explanationLanguageSwitchSaveError')}
              </p>
            )}
            <p className="text-sm">
              <Link
                href="/help/explanation-language"
                className="rounded-sm text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring active:opacity-70"
              >
                How explanation languages work
              </Link>
            </p>
            {saveLanguage.isError && (
              <p role="alert" className="text-sm text-destructive">
                {SAVE_FAILED_MESSAGE}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>AI word lookup</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading && <p className="text-muted-foreground">Loading...</p>}
          {error && (
            <p className="text-destructive">
              {error instanceof Error
                ? error.message
                : 'Failed to load settings'}
            </p>
          )}

          {aiFallback && (
            <>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="ai-word-fallback">
                  Look up unknown words with AI automatically
                </Label>
                <Switch
                  id="ai-word-fallback"
                  checked={checked}
                  disabled={!aiFallback.editable || save.isPending}
                  onCheckedChange={(next) => save.mutate(next)}
                />
              </div>

              <p className="text-sm text-muted-foreground">
                When a word isn&apos;t in the dictionary, Catglish can look it
                up with AI. Only the word itself is sent to an AI provider,
                never the sentence or the page. Each AI lookup uses credits.
                This setting also applies in the Catglish extension.
              </p>

              {!aiFallback.editable && currentEdition() !== 'cn' && (
                <p className="text-sm">
                  AI lookup is available with a subscription or a credit
                  balance.{' '}
                  <Link href="/billing" className="underline">
                    Subscribe or buy credits
                  </Link>
                </p>
              )}

              {save.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {save.error instanceof Error
                    ? save.error.message
                    : 'Could not save the setting'}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="text-sm font-medium">Theme</span>
            <ThemeSwitch
              name="settings-theme"
              disabled={!switchingEnabled}
              labels={{
                group: 'Theme',
                light: 'Light',
                dark: 'Dark',
                system: 'System',
              }}
            />
          </div>
          {!switchingEnabled && (
            <p className="text-sm text-muted-foreground">
              Theme switching is unavailable in this release.
            </p>
          )}
        </CardContent>
      </Card>

      <DeleteAccountCard />
    </div>
  )
}
