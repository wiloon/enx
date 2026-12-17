import type {
  PreferenceChanges as BasePreferenceChanges,
  PreferencesData as BasePreferencesData,
  PreferenceView,
} from './index'

export type PreferencesData = BasePreferencesData & {
  // An older API response can omit the switch preference.
  explanationLanguageSwitch?: PreferenceView
}

export type PreferenceChanges = BasePreferenceChanges & {
  explanationLanguageSwitch?: boolean | null
}
