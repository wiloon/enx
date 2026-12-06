import { languageBarOffer, uiLanguageOfPathname } from '../uiLanguageBar'

describe('languageBarOffer', () => {
  it.each(['zh-CN', 'zh', 'ZH-tw', 'zh-Hans-CN'])(
    'offers Chinese on an English page when the first preference is %s',
    (tag) => {
      expect(
        languageBarOffer({ page: 'en', languages: [tag], shown: false })
      ).toBe('zh')
    }
  )

  it.each(['en-US', 'en', 'EN-gb'])(
    'offers English on a Chinese page when the first preference is %s',
    (tag) => {
      expect(
        languageBarOffer({ page: 'zh', languages: [tag], shown: false })
      ).toBe('en')
    }
  )

  it('offers nothing when the first preference matches the page', () => {
    expect(
      languageBarOffer({ page: 'en', languages: ['en-US'], shown: false })
    ).toBeNull()
    expect(
      languageBarOffer({ page: 'zh', languages: ['zh-CN'], shown: false })
    ).toBeNull()
  })

  it('offers nothing for another base language, even if a later one qualifies', () => {
    expect(
      languageBarOffer({
        page: 'en',
        languages: ['fr-FR', 'zh-CN'],
        shown: false,
      })
    ).toBeNull()
    expect(
      languageBarOffer({ page: 'zh', languages: ['de', 'en-US'], shown: false })
    ).toBeNull()
  })

  it('does not take a tag that merely starts with the letters', () => {
    expect(
      languageBarOffer({ page: 'en', languages: ['zha'], shown: false })
    ).toBeNull()
    expect(
      languageBarOffer({ page: 'zh', languages: ['eng'], shown: false })
    ).toBeNull()
  })

  it('offers nothing for an empty list', () => {
    expect(
      languageBarOffer({ page: 'en', languages: [], shown: false })
    ).toBeNull()
  })

  it('offers nothing once the bar has appeared', () => {
    expect(
      languageBarOffer({ page: 'en', languages: ['zh-CN'], shown: true })
    ).toBeNull()
  })
})

describe('uiLanguageOfPathname', () => {
  it.each([
    ['/zh', 'zh'],
    ['/zh/privacy', 'zh'],
    ['/', 'en'],
    ['/privacy', 'en'],
    ['/zhuang', 'en'],
  ])('reads %s as %s with an English default', (pathname, language) => {
    expect(uiLanguageOfPathname(pathname, 'en')).toBe(language)
  })

  it.each([
    ['/en', 'en'],
    ['/en/pricing', 'en'],
    ['/', 'zh'],
    ['/pricing', 'zh'],
    ['/entry', 'zh'],
  ])('reads %s as %s with a Chinese default', (pathname, language) => {
    expect(uiLanguageOfPathname(pathname, 'zh')).toBe(language)
  })
})
