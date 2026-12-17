import {
  UI_LANGUAGE_CHOICE_COOKIE,
  hrefInUiLanguage,
  isLocalisedByChoice,
  isLocalisedPath,
  localisedAlternates,
  normaliseUiDefaultLanguage,
  offersLanguageChoice,
  parseOfferedUiLanguages,
  redirectToOfferedLanguage,
  resolveUiLanguageConfig,
  uiLanguageChoiceCookie,
  uiLanguageOutsideLocale,
  uiLanguageSwitch,
} from '../uiLanguage'

describe('isLocalisedPath', () => {
  it.each(['/privacy', '/terms', '/refund', '/data-sources'])(
    'treats %s as localised, unprefixed or with /zh or /en',
    (path) => {
      expect(isLocalisedPath(path)).toBe(true)
      expect(isLocalisedPath(`/zh${path}`)).toBe(true)
      expect(isLocalisedPath(`/en${path}`)).toBe(true)
    }
  )

  it.each(['/', '/zh', '/en'])(
    'treats the landing root %s as localised',
    (path) => {
      expect(isLocalisedPath(path)).toBe(true)
    }
  )

  it.each(['/help', '/zh/help', '/en/help', '/app', '/zh/app', '/zhx'])(
    'does not treat %s as localised',
    (path) => {
      expect(isLocalisedPath(path)).toBe(false)
    }
  )

  it('does not match a path that merely starts like a localised one', () => {
    expect(isLocalisedPath('/privacyx')).toBe(false)
    expect(isLocalisedPath('/fr/privacy')).toBe(false)
  })
})

describe('isLocalisedByChoice', () => {
  it.each([
    '/welcome',
    '/join/abc',
    '/sign-in',
    '/sign-up',
    '/sign-in/factor-one',
    '/sign-up/verify-email-address',
    '/sign-in/sso-callback',
  ])('follows the choice on %s', (path) => {
    expect(isLocalisedByChoice(path)).toBe(true)
  })

  it.each(['/sign-in-extra', '/sign-upx', '/help', '/app', '/'])(
    'does not on %s',
    (path) => {
      expect(isLocalisedByChoice(path)).toBe(false)
    }
  )
})

describe('normaliseUiDefaultLanguage', () => {
  it.each([
    [undefined, 'en', false],
    ['', 'en', false],
    ['en', 'en', false],
    ['zh', 'zh', false],
    ['zh-CN', 'en', true],
    ['ZH', 'en', true],
    ['fr', 'en', true],
  ])('reads %p as %s (invalid: %s)', (value, language, invalid) => {
    expect(normaliseUiDefaultLanguage(value)).toEqual({ language, invalid })
  })
})

describe('uiLanguageSwitch', () => {
  it('leads from an English localised page to its /zh version', () => {
    expect(uiLanguageSwitch('/privacy', 'zh', 'en')).toEqual({
      kind: 'navigate',
      href: '/zh/privacy',
    })
  })

  it('leads from a Chinese localised page back to the unprefixed URL', () => {
    expect(uiLanguageSwitch('/zh/privacy', 'en', 'en')).toEqual({
      kind: 'navigate',
      href: '/privacy',
    })
  })

  it('stays on a page with no Chinese version yet', () => {
    expect(uiLanguageSwitch('/help', 'zh', 'en')).toEqual({ kind: 'stay' })
  })

  it('routes both ways between / and /zh', () => {
    expect(uiLanguageSwitch('/', 'zh', 'en')).toEqual({
      kind: 'navigate',
      href: '/zh',
    })
    expect(uiLanguageSwitch('/zh', 'en', 'en')).toEqual({
      kind: 'navigate',
      href: '/',
    })
  })

  it('with a Chinese default, leads between the unprefixed URL and /en', () => {
    expect(uiLanguageSwitch('/pricing', 'en', 'zh')).toEqual({
      kind: 'navigate',
      href: '/en/pricing',
    })
    expect(uiLanguageSwitch('/en/pricing', 'zh', 'zh')).toEqual({
      kind: 'navigate',
      href: '/pricing',
    })
    expect(uiLanguageSwitch('/', 'en', 'zh')).toEqual({
      kind: 'navigate',
      href: '/en',
    })
    expect(uiLanguageSwitch('/en', 'zh', 'zh')).toEqual({
      kind: 'navigate',
      href: '/',
    })
  })
})

describe('uiLanguageOutsideLocale', () => {
  it.each([
    [undefined, undefined],
    ['zh', undefined],
    ['zh', 'zh'],
    [undefined, 'zh'],
  ])(
    'is English on a page not localised by choice (cookie %s, default %s)',
    (choice, deploymentDefault) => {
      expect(
        uiLanguageOutsideLocale({
          localisedByChoice: false,
          choice,
          deploymentDefault,
        })
      ).toBe('en')
    }
  )

  it('follows the cookie on a page localised by choice', () => {
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: true,
        choice: 'zh',
        deploymentDefault: 'en',
      })
    ).toBe('zh')
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: true,
        choice: 'en',
        deploymentDefault: 'zh',
      })
    ).toBe('en')
  })

  it('resolves a claim page by the choice, then the deployment default', () => {
    const localisedByChoice = isLocalisedByChoice('/join/abc')
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice,
        choice: 'zh',
        deploymentDefault: 'en',
      })
    ).toBe('zh')
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice,
        choice: undefined,
        deploymentDefault: 'zh',
      })
    ).toBe('zh')
  })

  it('falls back to the deployment default without a valid choice', () => {
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: true,
        choice: undefined,
        deploymentDefault: 'zh',
      })
    ).toBe('zh')
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: true,
        choice: 'fr',
        deploymentDefault: 'zh',
      })
    ).toBe('zh')
  })

  it('treats an unset or unknown deployment default as English', () => {
    for (const deploymentDefault of [undefined, '', 'fr', 'ZH']) {
      expect(
        uiLanguageOutsideLocale({
          localisedByChoice: true,
          choice: undefined,
          deploymentDefault,
        })
      ).toBe('en')
    }
  })
})

describe('uiLanguageChoiceCookie', () => {
  it('keeps the choice for a year, site-wide, SameSite=Lax', () => {
    expect(UI_LANGUAGE_CHOICE_COOKIE).toBe('catglish_ui_language')
    expect(uiLanguageChoiceCookie('zh')).toBe(
      'catglish_ui_language=zh; Max-Age=31536000; Path=/; SameSite=Lax'
    )
  })
})

describe('hrefInUiLanguage', () => {
  it('prefixes a localised path on a Chinese page', () => {
    expect(hrefInUiLanguage('/privacy', 'zh', 'en')).toBe('/zh/privacy')
  })

  it('leaves a localised path unprefixed on an English page', () => {
    expect(hrefInUiLanguage('/privacy', 'en', 'en')).toBe('/privacy')
  })

  it('leaves other paths unprefixed in either language', () => {
    expect(hrefInUiLanguage('/help', 'zh', 'en')).toBe('/help')
    expect(hrefInUiLanguage('/pricing', 'zh', 'en')).toBe('/zh/pricing')
    expect(hrefInUiLanguage('/pricing', 'en', 'en')).toBe('/pricing')
    expect(hrefInUiLanguage('/app', 'zh', 'en')).toBe('/app')
  })

  it('localises the landing root, keeping fragment and query, without a trailing slash', () => {
    expect(hrefInUiLanguage('/', 'zh', 'en')).toBe('/zh')
    expect(hrefInUiLanguage('/', 'en', 'en')).toBe('/')
    expect(hrefInUiLanguage('/#features', 'zh', 'en')).toBe('/zh#features')
    expect(hrefInUiLanguage('/#features', 'en', 'en')).toBe('/#features')
    expect(hrefInUiLanguage('/?ref=x#compare', 'zh', 'en')).toBe(
      '/zh?ref=x#compare'
    )
    expect(hrefInUiLanguage('/pricing?a=1#b', 'zh', 'en')).toBe(
      '/zh/pricing?a=1#b'
    )
  })

  it('with a Chinese default, Chinese is unprefixed and English is under /en', () => {
    expect(hrefInUiLanguage('/privacy', 'zh', 'zh')).toBe('/privacy')
    expect(hrefInUiLanguage('/privacy', 'en', 'zh')).toBe('/en/privacy')
    expect(hrefInUiLanguage('/', 'zh', 'zh')).toBe('/')
    expect(hrefInUiLanguage('/', 'en', 'zh')).toBe('/en')
    expect(hrefInUiLanguage('/#features', 'en', 'zh')).toBe('/en#features')
    expect(hrefInUiLanguage('/?ref=x#compare', 'en', 'zh')).toBe(
      '/en?ref=x#compare'
    )
    expect(hrefInUiLanguage('/pricing?a=1#b', 'en', 'zh')).toBe(
      '/en/pricing?a=1#b'
    )
    expect(hrefInUiLanguage('/help', 'en', 'zh')).toBe('/help')
  })
})

describe('localisedAlternates', () => {
  it('gives the two landing URLs / and /zh', () => {
    const languages = { en: '/', zh: '/zh' }
    expect(localisedAlternates('/', 'en', 'en')).toEqual({
      canonical: '/',
      languages,
    })
    expect(localisedAlternates('/', 'zh', 'en')).toEqual({
      canonical: '/zh',
      languages,
    })
  })

  it('gives each version its own canonical and lists both languages', () => {
    const languages = { en: '/terms', zh: '/zh/terms' }
    expect(localisedAlternates('/terms', 'en', 'en')).toEqual({
      canonical: '/terms',
      languages,
    })
    expect(localisedAlternates('/terms', 'zh', 'en')).toEqual({
      canonical: '/zh/terms',
      languages,
    })
  })

  it('with a Chinese default, Chinese is canonical unprefixed and English is /en', () => {
    const languages = { en: '/en/terms', zh: '/terms' }
    expect(localisedAlternates('/terms', 'zh', 'zh')).toEqual({
      canonical: '/terms',
      languages,
    })
    expect(localisedAlternates('/terms', 'en', 'zh')).toEqual({
      canonical: '/en/terms',
      languages,
    })
  })
})

describe('resolveUiLanguageConfig', () => {
  const resolve = (languages: string | undefined, defaultLanguage?: string) =>
    resolveUiLanguageConfig({ languages, defaultLanguage })

  it('offers both languages when UI_LANGUAGES is unset', () => {
    expect(resolve(undefined)).toEqual({
      offered: ['en', 'zh'],
      defaultLanguage: 'en',
    })
  })

  it('keeps the existing default handling when UI_LANGUAGES is unset', () => {
    expect(resolve(undefined, 'zh').defaultLanguage).toBe('zh')
    expect(resolve(undefined, 'fr').defaultLanguage).toBe('en')
    expect(resolve(undefined, '').defaultLanguage).toBe('en')
  })

  it.each(['en,zh', ' en , zh ', 'zh,en', 'en,en,zh'])(
    'offers both languages for the list %j',
    (value) => {
      expect(resolve(value).offered).toEqual(['en', 'zh'])
    }
  )

  it.each(['en', ' en '])('offers English only for %j', (value) => {
    expect(resolve(value)).toEqual({ offered: ['en'], defaultLanguage: 'en' })
  })

  it('takes a default inside the offered list', () => {
    expect(resolve('en,zh', 'zh').defaultLanguage).toBe('zh')
    expect(resolve('en', 'en').defaultLanguage).toBe('en')
  })

  it('defaults to Chinese when the public China review site offers only Chinese', () => {
    const settings = {
      languages: 'zh',
      defaultLanguage: undefined,
      edition: 'cn',
      authProvider: 'none',
    }
    expect(resolveUiLanguageConfig(settings)).toEqual({
      offered: ['zh'],
      defaultLanguage: 'zh',
    })
  })

  it.each([
    '',
    ' ',
    'en,',
    ',en',
    'en,,zh',
    'fr',
    'en,fr',
    'EN',
    'zh',
    'zh,zh',
  ])('rejects UI_LANGUAGES=%j and names the setting', (value) => {
    expect(() => resolve(value)).toThrow(/UI_LANGUAGES/)
  })

  it.each([
    ['en', 'zh'],
    ['en', 'fr'],
    ['en', ''],
    ['en,zh', 'fr'],
  ])('rejects UI_LANGUAGES=%j with the default %j', (languages, fallback) => {
    expect(() => resolve(languages, fallback)).toThrow(/UI_DEFAULT_LANGUAGE/)
  })
})

describe('offered languages in the browser', () => {
  it('parses the injected list, treating a missing one as both', () => {
    expect(parseOfferedUiLanguages('en')).toEqual(['en'])
    expect(parseOfferedUiLanguages('en,zh')).toEqual(['en', 'zh'])
    expect(parseOfferedUiLanguages('')).toEqual(['en', 'zh'])
  })

  it('offers a language choice only with more than one language', () => {
    expect(offersLanguageChoice(['en'])).toBe(false)
    expect(offersLanguageChoice(['en', 'zh'])).toBe(true)
  })
})

describe('redirectToOfferedLanguage', () => {
  it.each([
    ['/zh', '', '/'],
    ['/zh', '?a=1', '/?a=1'],
    ['/zh/pricing', '?plan=pro&x=1', '/pricing?plan=pro&x=1'],
    ['/zh/privacy', '', '/privacy'],
    ['/zh/terms', '', '/terms'],
    ['/zh/refund', '', '/refund'],
    ['/zh/data-sources', '?q=1', '/data-sources?q=1'],
  ])('sends %s%s to %s when English only', (pathname, search, expected) => {
    expect(redirectToOfferedLanguage(pathname, search, ['en'])).toBe(expected)
  })

  it('matches the locale the way Next decodes it', () => {
    expect(
      redirectToOfferedLanguage('/%7Ah/pricing', '?plan=pro', ['en'])
    ).toBe('/pricing?plan=pro')
    expect(redirectToOfferedLanguage('/%7Ah', '', ['en'])).toBe('/')
    expect(redirectToOfferedLanguage('/%E0%A4%A', '', ['en'])).toBeNull()
  })

  it('does not treat an encoded slash as a route separator', () => {
    expect(redirectToOfferedLanguage('/zh%2Fpricing', '', ['en'])).toBeNull()
  })

  it('leaves other paths and both-language setups alone', () => {
    expect(redirectToOfferedLanguage('/pricing', '', ['en'])).toBeNull()
    expect(redirectToOfferedLanguage('/welcome', '', ['en'])).toBeNull()
    expect(
      redirectToOfferedLanguage('/zh/pricing', '', ['en', 'zh'])
    ).toBeNull()
  })
})

describe('with English only offered', () => {
  it('publishes only the English canonical and hreflang', () => {
    expect(localisedAlternates('/terms', 'en', 'en', ['en'])).toEqual({
      canonical: '/terms',
      languages: { en: '/terms' },
    })
  })

  it('resolves the claim page to English despite a zh choice', () => {
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: isLocalisedByChoice('/join/abc'),
        choice: 'zh',
        deploymentDefault: 'zh',
        offered: ['en'],
      })
    ).toBe('en')
  })

  it('resolves a page outside [locale] to English despite a zh choice', () => {
    expect(
      uiLanguageOutsideLocale({
        localisedByChoice: true,
        choice: 'zh',
        deploymentDefault: 'en',
        offered: ['en'],
      })
    ).toBe('en')
  })
})
