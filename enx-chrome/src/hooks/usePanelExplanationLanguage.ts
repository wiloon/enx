import { useCallback } from 'react'
import { useCurrentExplanationLanguage } from './useCurrentExplanationLanguage'
import { useExplanationLanguage } from './useExplanationLanguage'
import { asExplanationLanguage } from '@/lib/assumedExplanationLanguage'
import { explanationLanguageSwitchEnabled } from '@/lib/explanationLanguage'
import {
  fetchPreferences,
  type PreferencesResult,
} from '@/lib/serverPreferences'

// The saved preference, live: the hook reads it once, and the cache it reads
// is rewritten whenever a save or a re-read lands, in any extension page.
const usePanelLanguagePreferences = (tabId: number | undefined) => {
  const read = useCallback(async (): Promise<PreferencesResult> => {
    if (tabId !== undefined) {
      const result = (await chrome.tabs
        .sendMessage(tabId, {
          action: 'refreshExplanationLanguagePreferences',
        })
        .catch(() => undefined)) as PreferencesResult | undefined
      if (typeof result?.ok === 'boolean') return result
    }
    return fetchPreferences()
  }, [tabId])
  return useExplanationLanguage(read)
}

export const usePanelExplanationLanguage = (tabId: number | undefined) => {
  const { current, choose, switchEnabled, initialized } =
    useCurrentExplanationLanguage(tabId)
  const { state, choose: save } = usePanelLanguagePreferences(tabId)
  const preference = asExplanationLanguage(
    state.preferences?.explanationLanguage?.effective
  )
  const enabled =
    explanationLanguageSwitchEnabled(
      state.read === 'ready' ? state.preferences : null
    ) && switchEnabled !== false
  const shown = (enabled ? current : undefined) ?? preference
  // Cached preferences can be shown during startup, but clicks need confirmation.
  const effective = initialized && state.read === 'ready' ? shown : undefined
  return { current, choose, state, save, preference, enabled, shown, effective }
}
