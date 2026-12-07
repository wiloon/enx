// The layout's document pulls in the auth adapter (Clerk, ESM-only), which the
// metadata under test does not touch.
jest.mock('@/components/site/RootDocument', () => ({
  __esModule: true,
  default: () => null,
  rootMetadata: {},
}))

jest.mock('next-intl/server', () =>
  jest.requireActual('@/test-utils/serverIntl')
)

import * as layout from '../layout'
import * as landing from '../page'
import * as pricing from '../pricing/page'
import * as privacy from '../privacy/page'
import * as terms from '../terms/page'
import * as refund from '../refund/page'
import * as dataSources from '../data-sources/page'
import * as beta from '../beta/page'

// ADR-096: each language version of a legal page names itself as canonical
// and lists both versions, so search engines treat them as translations.

const params = (locale: string) => ({
  params: Promise.resolve({ locale }),
  searchParams: Promise.resolve({}),
})

describe.each([
  ['/privacy', privacy, /Privacy Policy/, /隐私政策/],
  ['/terms', terms, /Terms of Service/, /用户协议/],
  ['/refund', refund, /Refund Policy/, /退款政策/],
  ['/data-sources', dataSources, /Data sources/, /数据来源/],
  ['/beta', beta, /^Catglish Beta$/, /^Catglish 内测$/],
])('%s metadata', (path, page, enTitle, zhTitle) => {
  it('is the canonical English version without a prefix', async () => {
    const metadata = await page.generateMetadata(params('en'))

    expect(metadata.title).toMatch(enTitle)
    expect(metadata.alternates).toEqual({
      canonical: path,
      languages: { en: path, zh: `/zh${path}` },
    })
  })

  it('is the canonical Chinese version under /zh', async () => {
    const metadata = await page.generateMetadata(params('zh'))

    expect(metadata.title).toMatch(zhTitle)
    expect(metadata.alternates).toEqual({
      canonical: `/zh${path}`,
      languages: { en: path, zh: `/zh${path}` },
    })
  })
})

// ADR-106 Decision 4: the deployment default language is the unprefixed one.
describe('metadata with UI_DEFAULT_LANGUAGE', () => {
  const original = process.env.UI_DEFAULT_LANGUAGE
  afterEach(() => {
    if (original === undefined) delete process.env.UI_DEFAULT_LANGUAGE
    else process.env.UI_DEFAULT_LANGUAGE = original
  })

  it.each([
    ['/privacy', privacy],
    ['/terms', terms],
    ['/refund', refund],
    ['/data-sources', dataSources],
    ['/beta', beta],
  ])(
    '%s is unprefixed in Chinese and under /en in English, with zh',
    async (path, page) => {
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      const languages = { en: `/en${path}`, zh: path }

      expect((await page.generateMetadata(params('zh'))).alternates).toEqual({
        canonical: path,
        languages,
      })
      expect((await page.generateMetadata(params('en'))).alternates).toEqual({
        canonical: `/en${path}`,
        languages,
      })
    }
  )

  it('names / and /en for the landing page with zh', async () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    const languages = { en: '/en', zh: '/' }
    expect((await landing.generateMetadata(params('zh'))).alternates).toEqual({
      canonical: '/',
      languages,
    })
    expect((await landing.generateMetadata(params('en'))).alternates).toEqual({
      canonical: '/en',
      languages,
    })
  })

  it('uses the English-default URLs for an invalid value', async () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh-CN'
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await privacy.generateMetadata(params('en'))).alternates).toEqual({
      canonical: '/privacy',
      languages: { en: '/privacy', zh: '/zh/privacy' },
    })
    warn.mockRestore()
  })
})

// ADR-105: every public page under [locale] renders per request.
it('renders every localised public page per request, from the layout', () => {
  expect(layout.dynamic).toBe('force-dynamic')
})

// ADR-108: with UI_LANGUAGES=en only the English canonical and hreflang remain.
describe('metadata with UI_LANGUAGES=en', () => {
  beforeEach(() => {
    process.env.UI_LANGUAGES = 'en'
  })
  afterEach(() => {
    delete process.env.UI_LANGUAGES
  })

  it.each([
    ['/', landing],
    ['/pricing', pricing],
    ['/privacy', privacy],
    ['/terms', terms],
    ['/refund', refund],
    ['/data-sources', dataSources],
    ['/beta', beta],
  ])('%s names only its English URL', async (path, page) => {
    const metadata = await page.generateMetadata(params('en'))

    expect(metadata.alternates).toEqual({
      canonical: path,
      languages: { en: path },
    })
  })

  it('also lists both languages again once UI_LANGUAGES offers them', async () => {
    process.env.UI_LANGUAGES = 'en,zh'
    const metadata = await terms.generateMetadata(params('en'))

    expect(metadata.alternates?.languages).toEqual({
      en: '/terms',
      zh: '/zh/terms',
    })
  })
})

it('describes the beta page in the page language', async () => {
  expect((await beta.generateMetadata(params('en'))).description).toBe(
    'What the Catglish beta is, what testers get, and how feedback is rewarded.'
  )
  expect((await beta.generateMetadata(params('zh'))).description).toMatch(
    /内测/
  )
})

describe('landing page metadata', () => {
  it('is the English landing page at / with an English title and description', async () => {
    const metadata = await landing.generateMetadata(params('en'))

    expect(metadata.title).toBe('Catglish — Read English in English')
    expect(metadata.description).toMatch(/^Catglish keeps you reading English/)
    expect(metadata.alternates).toEqual({
      canonical: '/',
      languages: { en: '/', zh: '/zh' },
    })
  })

  it('is the Chinese landing page at /zh, titled with the owner-approved line', async () => {
    const metadata = await landing.generateMetadata(params('zh'))

    expect(metadata.title).toBe('Catglish — 用英文读懂英文')
    expect(metadata.description).toMatch(/用英文读懂英文/)
    expect(metadata.alternates).toEqual({
      canonical: '/zh',
      languages: { en: '/', zh: '/zh' },
    })
  })
})
