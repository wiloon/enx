import { useEffect, useState } from 'react'
import { watchThemePolicy } from '@/lib/watchThemePolicy'
import { themePolicyRequired } from '@/lib/themePolicy'
import { config } from '@/config/env'
import AiWordFallbackSetting from '@/components/AiWordFallbackSetting'
import AppearanceSetting from '@/components/AppearanceSetting'
import ArticleChoiceSharingSetting from '@/components/ArticleChoiceSharingSetting'
import ExplanationLanguageSetting from '@/components/ExplanationLanguageSetting'
import SentenceSpanPairsSetting from '@/components/SentenceSpanPairsSetting'
import '@/index.css'
import { useWordHighlightEnabled } from '@/hooks/useWordHighlightEnabled'
import { useHoverSentenceTranslate } from '@/hooks/useHoverSentenceTranslate'
import { Provider } from 'jotai'
import { OptionsPreferencesProvider } from './OptionsPreferences'

function OptionsContent() {
  const [selectable, setSelectable] = useState(() => !themePolicyRequired(config.environment))
  useEffect(
    () => watchThemePolicy(expiry => setSelectable(expiry > Date.now())),
    []
  )
  const { enabled: wordHighlightEnabled, setEnabled: setWordHighlightEnabled } =
    useWordHighlightEnabled()
  const {
    translateEnabled: hoverTranslateEnabled,
    setTranslateEnabled: setHoverTranslateEnabled,
    shadeEnabled: hoverShadeEnabled,
    setShadeEnabled: setHoverShadeEnabled,
  } = useHoverSentenceTranslate()

  return (
    <div className="min-h-screen bg-muted p-8">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold text-foreground mb-8">
          Catglish Extension Options
        </h1>

        {/* Current Environment Info: fixed when the extension is built */}
        <div className="bg-brand-muted border border-brand/25 rounded-lg p-4 mb-6">
          <h3 className="text-sm font-semibold text-brand mb-2">
            Current Environment
          </h3>
          <p className="text-sm text-brand">
            <span className="font-medium">Mode:</span> {config.environment}
          </p>
          <p className="text-sm text-brand">
            <span className="font-medium">API:</span> {config.apiBaseUrl}
          </p>
        </div>

        {/* Appearance (ADR-087) */}
        <div className="bg-background rounded-lg shadow-lg p-6 mb-6">
          <h2 className="text-xl font-semibold mb-4 text-foreground">
            Appearance
          </h2>
          <AppearanceSetting selectable={selectable} />
        </div>

        {/* Reading Preferences */}
        <div className="bg-background rounded-lg shadow-lg p-6 mb-6">
          <h2 className="text-xl font-semibold mb-4 text-foreground">
            Reading Preferences
          </h2>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              data-testid="word-highlight-toggle"
              checked={wordHighlightEnabled}
              onChange={e => setWordHighlightEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 rounded-sm border-border accent-brand focus:ring-brand"
            />
            <span>
              <span className="block text-sm font-medium text-foreground">
                Highlight vocabulary while reading
              </span>
              <span className="block text-sm text-muted-foreground">
                Underlines the words you&apos;ve looked up, wherever they
                appear. Turn off for a clean page — you can still click any word
                to look it up.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 cursor-pointer mt-4">
            <input
              type="checkbox"
              data-testid="hover-sentence-translate-toggle"
              checked={hoverTranslateEnabled}
              onChange={e => setHoverTranslateEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 rounded-sm border-border accent-brand focus:ring-brand"
            />
            <span>
              <span className="block text-sm font-medium text-foreground">
                Show a translate button at the end of the sentence under the
                pointer
              </span>
              <span className="block text-sm text-muted-foreground">
                After a short pause on a word, a translate button appears at
                that sentence&apos;s end. It does not look the word up.
              </span>
            </span>
          </label>
          <label
            className={`flex items-start gap-3 mt-4 ${
              hoverTranslateEnabled ? 'cursor-pointer' : 'opacity-60'
            }`}
          >
            <input
              type="checkbox"
              data-testid="hover-sentence-shade-toggle"
              checked={hoverShadeEnabled}
              disabled={!hoverTranslateEnabled}
              onChange={e => setHoverShadeEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 rounded-sm border-border accent-brand focus:ring-brand disabled:cursor-not-allowed"
            />
            <span>
              <span className="block text-sm font-medium text-foreground">
                Shade the sentence under the pointer
              </span>
              <span className="block text-sm text-muted-foreground">
                A light wash marks the sentence the translate button will send.
              </span>
            </span>
          </label>
        </div>

        {/* Explanation language (stored in the account, ADR-129) */}
        <ExplanationLanguageSetting />

        {/* AI settings (stored in the account, ADR-044) */}
        <div className="bg-background rounded-lg shadow-lg p-6 mb-6">
          <h2 className="text-xl font-semibold mb-4 text-foreground">
            AI Features
          </h2>
          <AiWordFallbackSetting />
          <SentenceSpanPairsSetting />
        </div>

        {/* Article choice sharing (ADR-073), asked by the popup first */}
        <div className="bg-background rounded-lg shadow-lg p-6 mb-6">
          <h2 className="text-xl font-semibold mb-4 text-foreground">
            Article Detection
          </h2>
          <ArticleChoiceSharingSetting />
        </div>
      </div>
    </div>
  )
}

export default function Options() {
  return (
    <Provider>
      <OptionsPreferencesProvider>
        <OptionsContent />
      </OptionsPreferencesProvider>
    </Provider>
  )
}
