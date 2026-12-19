import sitemap from '../sitemap'

// #1424: the China review sitemap lists only served public pages, Chinese
// unprefixed and English under /en, with matching alternates.
describe('the cn edition sitemap', () => {
  const saved = { ...process.env }

  beforeEach(() => {
    process.env = {
      ...saved,
      EDITION: 'cn',
      AUTH_PROVIDER: 'none',
      UI_DEFAULT_LANGUAGE: 'zh',
      SITE_URL: 'https://catglish.net',
    }
  })

  afterAll(() => {
    process.env = saved
  })

  it('lists help guides when Logto is enabled', () => {
    process.env.AUTH_PROVIDER = 'logto'
    expect(sitemap().map((entry) => entry.url)).toContain(
      'https://catglish.net/help'
    )
  })

  it('lists both language versions of each public page and nothing redirected', () => {
    const entries = sitemap()
    const urls = entries.map((e) => e.url)

    expect(urls.sort()).toEqual(
      [
        '',
        '/en',
        '/pricing',
        '/en/pricing',
        '/privacy',
        '/en/privacy',
        '/terms',
        '/en/terms',
        '/refund',
        '/en/refund',
        '/data-sources',
        '/en/data-sources',
        '/beta',
        '/en/beta',
      ]
        .map((path) => `https://catglish.net${path || '/'}`)
        .sort()
    )
    expect(urls.join(' ')).not.toMatch(/help|\/zh/)
    expect(entries).toContainEqual(
      expect.objectContaining({
        url: 'https://catglish.net/pricing',
        alternates: {
          languages: {
            zh: 'https://catglish.net/pricing',
            en: 'https://catglish.net/en/pricing',
          },
        },
      })
    )
  })
})
