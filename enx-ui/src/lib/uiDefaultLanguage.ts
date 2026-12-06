import { normaliseUiDefaultLanguage, type UiLanguage } from './uiLanguage'

// Server side: the deployment default UI language (ADR-106 Decision 4), read
// from UI_DEFAULT_LANGUAGE on every call so one image serves either default.
// An invalid value behaves like `en` and is warned about once per distinct
// value, not on every request.
const warned = new Set<string>()

export function serverUiDefaultLanguage(): UiLanguage {
  const raw = process.env.UI_DEFAULT_LANGUAGE
  const { language, invalid } = normaliseUiDefaultLanguage(raw)
  if (invalid && raw !== undefined && !warned.has(raw)) {
    warned.add(raw)
    console.warn(
      `UI_DEFAULT_LANGUAGE=${JSON.stringify(raw)} is not a UI language (en or zh); using "en"`
    )
  }
  return language
}
