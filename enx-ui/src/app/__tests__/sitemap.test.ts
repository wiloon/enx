import sitemap from '../sitemap'

// ADR-096: each localised page is listed in both languages, and each entry
// names the other as its alternate.
it('lists both language versions of each localised page, linked as alternates', () => {
  const entries = sitemap()
  for (const path of [
    '/pricing',
    '/privacy',
    '/terms',
    '/refund',
    '/data-sources',
    '/beta',
  ]) {
    const languages = {
      en: `https://enx.wiloon.lab${path}`,
      zh: `https://enx.wiloon.lab/zh${path}`,
    }
    for (const url of Object.values(languages)) {
      expect(entries).toContainEqual(
        expect.objectContaining({ url, alternates: { languages } })
      )
    }
  }
})

it('lists each pricing URL once, monthly at priority 0.8, with both language alternates', () => {
  const languages = {
    en: 'https://enx.wiloon.lab/pricing',
    zh: 'https://enx.wiloon.lab/zh/pricing',
  }
  const entries = sitemap()
  for (const url of Object.values(languages)) {
    expect(entries.filter((entry) => entry.url === url)).toEqual([
      {
        url,
        changeFrequency: 'monthly',
        priority: 0.8,
        alternates: { languages },
      },
    ])
  }
})

it('lists the two landing URLs once each, at priority 1, with reciprocal alternates', () => {
  const languages = {
    en: 'https://enx.wiloon.lab/',
    zh: 'https://enx.wiloon.lab/zh',
  }
  const entries = sitemap()
  for (const url of Object.values(languages)) {
    expect(entries.filter((entry) => entry.url === url)).toEqual([
      {
        url,
        changeFrequency: 'monthly',
        priority: 1,
        alternates: { languages },
      },
    ])
  }
  // The standalone root entry is gone: no entry duplicates the English URL.
  expect(entries.filter((entry) => entry.url.endsWith('/zh/'))).toEqual([])
})

it('lists a page that is not localised once, without a language prefix', () => {
  const urls = sitemap().map((entry) => entry.url)
  expect(urls).toContain('https://enx.wiloon.lab/help')
  expect(urls.filter((url) => url.includes('/zh/help'))).toEqual([])
})

describe('with UI_LANGUAGES=en', () => {
  beforeEach(() => {
    process.env.UI_LANGUAGES = 'en'
  })
  afterEach(() => {
    delete process.env.UI_LANGUAGES
  })

  it('lists English URLs and English alternates only', () => {
    const entries = sitemap()
    expect(entries.filter((entry) => entry.url.includes('/zh'))).toEqual([])
    expect(JSON.stringify(entries)).not.toMatch(/\/zh|"zh"/)
    expect(entries).toContainEqual({
      url: 'https://enx.wiloon.lab/pricing',
      changeFrequency: 'monthly',
      priority: 0.8,
      alternates: { languages: { en: 'https://enx.wiloon.lab/pricing' } },
    })
    expect(entries).toContainEqual(
      expect.objectContaining({ url: 'https://enx.wiloon.lab/' })
    )
  })

  it('lists both languages with reciprocal alternates for en,zh', () => {
    process.env.UI_LANGUAGES = 'en,zh'
    const languages = {
      en: 'https://enx.wiloon.lab/terms',
      zh: 'https://enx.wiloon.lab/zh/terms',
    }
    for (const url of Object.values(languages)) {
      expect(sitemap()).toContainEqual(
        expect.objectContaining({ url, alternates: { languages } })
      )
    }
  })
})

describe('UI_DEFAULT_LANGUAGE', () => {
  const original = process.env.UI_DEFAULT_LANGUAGE
  afterEach(() => {
    if (original === undefined) delete process.env.UI_DEFAULT_LANGUAGE
    else process.env.UI_DEFAULT_LANGUAGE = original
  })

  it('with zh lists Chinese unprefixed and English under /en, reciprocally', () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    const entries = sitemap()
    for (const [path, en, zh] of [
      ['/', '/en', '/'],
      ['/pricing', '/en/pricing', '/pricing'],
      ['/terms', '/en/terms', '/terms'],
      ['/beta', '/en/beta', '/beta'],
    ]) {
      const languages = {
        en: `https://enx.wiloon.lab${en}`,
        zh: `https://enx.wiloon.lab${zh}`,
      }
      for (const url of Object.values(languages)) {
        expect(entries.filter((entry) => entry.url === url)).toEqual([
          expect.objectContaining({ url, alternates: { languages } }),
        ])
      }
      expect(path).toBeDefined()
    }
    expect(entries.map((entry) => entry.url)).not.toContain(
      'https://enx.wiloon.lab/zh/pricing'
    )
  })

  it('with an invalid value lists the English-default URLs', () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh-CN'
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const urls = sitemap().map((entry) => entry.url)
    expect(urls).toContain('https://enx.wiloon.lab/pricing')
    expect(urls).toContain('https://enx.wiloon.lab/zh/pricing')
    warn.mockRestore()
  })
})

describe('with a trailing slash in SITE_URL', () => {
  const original = process.env.SITE_URL
  beforeEach(() => {
    process.env.SITE_URL = 'https://example.com/'
  })
  afterEach(() => {
    if (original === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = original
  })

  it('never produces a double slash, for either landing entry or its alternates', () => {
    const entries = sitemap()
    const languages = {
      en: 'https://example.com/',
      zh: 'https://example.com/zh',
    }
    for (const url of Object.values(languages)) {
      expect(entries).toContainEqual(
        expect.objectContaining({ url, alternates: { languages } })
      )
    }
    expect(entries.filter((entry) => /\w\/\//.test(entry.url))).toEqual([])
  })
})
