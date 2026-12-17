import {
  openingState,
  saveShownLanguageOffer,
  type ExplanationLanguageState,
} from '@/lib/explanationLanguage'
import type { PreferencesData } from '@/lib/serverPreferences'

const preferencesWith = (effective: unknown): PreferencesData =>
  ({
    explanationLanguage: { effective, editable: true },
  }) as unknown as PreferencesData

const ready = (
  effective: unknown,
  extra: Partial<ExplanationLanguageState> = {}
): ExplanationLanguageState => ({
  ...openingState(preferencesWith(effective)),
  read: 'ready',
  ...extra,
})

describe('saveShownLanguageOffer (ADR-129)', () => {
  it.each([
    ['en', 'zh-Hans', 'Always explain in English'],
    ['zh-Hans', 'en', 'Always explain in Chinese'],
  ] as const)(
    'offers to keep %s when the preference is %s',
    (shown, effective, label) => {
      expect(saveShownLanguageOffer(ready(effective), shown)).toEqual({
        language: shown,
        label,
        disabled: false,
      })
    }
  )

  it('treats a definition without a language as zh-Hans', () => {
    expect(saveShownLanguageOffer(ready('en'), undefined)).toMatchObject({
      language: 'zh-Hans',
    })
  })

  it('stays, disabled, while a save is in flight', () => {
    expect(
      saveShownLanguageOffer(
        ready('zh-Hans', { saving: { explanationLanguage: 'en' } }),
        'en'
      )
    ).toEqual({
      language: 'en',
      label: 'Always explain in English',
      disabled: true,
    })
  })

  it.each([
    ['the shown language is the preference', ready('en'), 'en'],
    ['the read is pending', { ...ready('zh-Hans'), read: 'loading' }, 'en'],
    ['the read failed', { ...ready('zh-Hans'), read: 'unavailable' }, 'en'],
    ['signed out', { ...ready('zh-Hans'), read: 'signed-out' }, 'en'],
    ['effective is missing', { ...ready('zh-Hans'), preferences: {} }, 'en'],
    ['no preferences at all', { ...ready('zh-Hans'), preferences: null }, 'en'],
    ['effective is unrecognized', ready('fr'), 'en'],
    ['no definition is shown', ready('zh-Hans'), null],
  ] as const)('is hidden when %s', (_name, state, shown) => {
    expect(
      saveShownLanguageOffer(state as ExplanationLanguageState, shown)
    ).toBeNull()
  })
})
