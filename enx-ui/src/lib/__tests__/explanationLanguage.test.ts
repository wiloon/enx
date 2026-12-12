import {
  SAVE_FAILED_MESSAGE,
  saveShownLanguageOffer,
} from '../explanationLanguage'

describe('saveShownLanguageOffer', () => {
  it.each([
    ['en', 'zh-Hans', 'Always explain in English'],
    ['zh-Hans', 'en', 'Always explain in Chinese'],
  ])(
    'offers to save %s over the preference %s',
    (shown, preference, label) => {
      expect(saveShownLanguageOffer(shown, preference)).toEqual({
        language: shown,
        label,
      })
    }
  )

  it.each([
    ['equal languages', 'en', 'en'],
    ['no shown language', undefined, 'zh-Hans'],
    ['an unrecognized shown language', 'fr', 'zh-Hans'],
    ['an unknown preference', 'en', undefined],
    ['an unrecognized preference', 'en', 'fr'],
  ])('offers nothing for %s', (_name, shown, preference) => {
    expect(saveShownLanguageOffer(shown, preference)).toBeNull()
  })

  it('words the failure the way the extension does', () => {
    expect(SAVE_FAILED_MESSAGE).toBe("Couldn't save the explanation language.")
  })
})
