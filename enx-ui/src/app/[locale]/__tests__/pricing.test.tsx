import { screen, within } from '@testing-library/react'
import PricingPage, { generateMetadata } from '../pricing/page'
import { renderWithIntl } from '@/test-utils/intl'
import { pricingCtaHref } from '@/components/site/PricingCta'
import type { UiLanguage } from '@/lib/uiLanguage'

const mockUseAuth = jest.fn(() => ({ isSignedIn: false }))
jest.mock('@/auth/context', () => ({
  useAuthContext: () => mockUseAuth(),
}))

// The header's Chrome Store button asks whether the extension is installed;
// the real check resolves after render and has nothing to do with pricing.
jest.mock('next-intl/server', () =>
  jest.requireActual('@/test-utils/serverIntl')
)

jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

const originalFetch = global.fetch

function stubApiResponses(
  responses: Record<string, { body: unknown; ok?: boolean }>
) {
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const href = typeof input === 'string' ? input : input.toString()
    for (const [path, res] of Object.entries(responses)) {
      if (href.includes(path)) {
        return Promise.resolve({
          ok: res.ok ?? true,
          json: async () => res.body,
        })
      }
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({}),
    })
  }) as unknown as typeof fetch
}

beforeEach(() => {
  mockUseAuth.mockReturnValue({ isSignedIn: false })
  process.env.API_BASE_URL = 'http://api.test'
  // Default: unusable bodies → no-number Free copy / no trial line.
  stubApiResponses({})
})

afterEach(() => {
  global.fetch = originalFetch
})

const params = (locale: string) => ({
  params: Promise.resolve({ locale }),
  searchParams: Promise.resolve({}),
})

const card = (name: string) =>
  screen
    .getAllByText(name, { selector: '[data-slot="card-title"]' })[0]
    .closest('[data-slot="card"]') as HTMLElement

async function renderPricing(locale: UiLanguage = 'en') {
  renderWithIntl(await PricingPage(params(locale)), locale)
}

// Expected texts are written out by hand, independent of the messages and of
// plans.ts: the same USD prices and credit amounts in both languages.
const EN = {
  free: { name: 'Free', price: '$0' },
  plans: [
    ['Catglish Pro', '$3.99/mo', '500 credits/mo'],
    ['Catglish Pro+', '$9.99/mo', '1,500 credits/mo'],
    ['Catglish Max', '$19.99/mo', '4,000 credits/mo'],
  ],
  topups: [
    ['Small top-up', '$2.99', '300 credits'],
    ['Medium top-up', '$6.99', '750 credits'],
    ['Large top-up', '$12.99', '1,500 credits'],
  ],
}
const ZH = {
  free: { name: '免费版', price: 'US$0.00' },
  plans: [
    ['Catglish Pro', 'US$3.99/月', '500 积分/月'],
    ['Catglish Pro+', 'US$9.99/月', '1,500 积分/月'],
    ['Catglish Max', 'US$19.99/月', '4,000 积分/月'],
  ],
  topups: [
    ['小额充值', 'US$2.99', '300 积分'],
    ['中额充值', 'US$6.99', '750 积分'],
    ['大额充值', 'US$12.99', '1,500 积分'],
  ],
}

describe.each([
  ['en', EN],
  ['zh', ZH],
] as const)('/pricing in %s: cards', (locale, expected) => {
  it('shows every subscription plan with its price and credits', async () => {
    await renderPricing(locale)

    for (const [name, price, credits] of expected.plans) {
      const c = within(card(name))
      expect(c.getByText(price)).toBeInTheDocument()
      expect(c.getByText(credits)).toBeInTheDocument()
    }
  })

  it('shows every top-up tier with its price and credits', async () => {
    await renderPricing(locale)

    for (const [name, price, credits] of expected.topups) {
      const c = within(card(name))
      expect(c.getByText(price)).toBeInTheDocument()
      expect(c.getByText(credits)).toBeInTheDocument()
    }
  })

  it('shows the free tier, so a visitor knows what costs nothing', async () => {
    await renderPricing(locale)

    const c = within(card(expected.free.name))
    expect(c.getByText(expected.free.price)).toBeInTheDocument()
  })

  it('has no checkout buttons -- every call to action is a link', async () => {
    await renderPricing(locale)

    // Scoped to <main>: the site header's mobile-menu toggle is a button but
    // starts no checkout.
    expect(
      within(screen.getByRole('main')).queryAllByRole('button')
    ).toHaveLength(0)
  })

  it('does not advertise annual billing, which is not offered yet', async () => {
    await renderPricing(locale)

    expect(screen.queryByText(/\/yr|annual|yearly|年/i)).toBeNull()
  })
})

describe('/pricing in English', () => {
  it('has the headings and intro', async () => {
    await renderPricing('en')

    expect(
      screen.getByRole('heading', { level: 1, name: 'Pricing' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Reading, underlines and word lookups are free/)
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Monthly plans' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'One-time credits' })
    ).toBeInTheDocument()
  })

  it('shows the free tier features without a number by default', async () => {
    await renderPricing('en')

    const c = within(card('Free'))
    expect(
      c.getByText(
        'Underlines the words you have looked up, on any English page'
      )
    ).toBeInTheDocument()
    expect(
      c.getByText(
        'Click any word for its dictionary meaning, with a daily limit'
      )
    ).toBeInTheDocument()
    expect(
      c.getByText('A word list built from what you look up')
    ).toBeInTheDocument()
    expect(
      c.getByText(
        'AI translation uses credits from a trial, a plan, or a top-up.'
      )
    ).toBeInTheDocument()
  })

  // ADR-029: Free card shows the effective free ceiling from enx-api.
  it('names the free daily lookup limit from a usable upstream value', async () => {
    stubApiResponses({
      'free-daily-lookup-limit': { body: { free_daily_lookup_limit: 2345 } },
    })
    await renderPricing('en')

    expect(
      within(card('Free')).getByText(
        'Click any word for its dictionary meaning, up to 2,345 lookups a day'
      )
    ).toBeInTheDocument()
  })

  it('falls back to the no-number Free copy when the request fails', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('network')) as unknown as typeof fetch
    await renderPricing('en')

    const c = within(card('Free'))
    expect(
      c.getByText(
        'Click any word for its dictionary meaning, with a daily limit'
      )
    ).toBeInTheDocument()
    expect(c.queryByText(/up to .+ lookups a day/i)).toBeNull()
  })

  it('falls back to the no-number Free copy when the limit is unusable', async () => {
    stubApiResponses({
      'free-daily-lookup-limit': { body: { free_daily_lookup_limit: 0 } },
    })
    await renderPricing('en')

    expect(
      within(card('Free')).getByText(
        'Click any word for its dictionary meaning, with a daily limit'
      )
    ).toBeInTheDocument()
  })

  // ADR-098 Decision 9 / #1238: Free card shows trial amount and length from
  // enx-api; no trial line when the endpoint fails or the trial is off.
  it('names the sign-up trial credits and length from the trial-terms endpoint', async () => {
    stubApiResponses({
      'trial-terms': { body: { amount: 100, ttl_days: 30 } },
    })
    await renderPricing('en')

    expect(
      within(card('Free')).getByText(
        'New accounts get 100 free AI credits, valid for 30 days'
      )
    ).toBeInTheDocument()
  })

  it('shows no trial line when the trial-terms request fails', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('network')) as unknown as typeof fetch
    await renderPricing('en')

    expect(
      within(card('Free')).queryByText(/free AI credits, valid for/i)
    ).toBeNull()
  })

  it('shows no trial line when the trial is off', async () => {
    stubApiResponses({
      'trial-terms': { body: { amount: 0, ttl_days: 0 } },
    })
    await renderPricing('en')

    expect(
      within(card('Free')).queryByText(/free AI credits, valid for/i)
    ).toBeNull()
  })

  it('lists what every paid plan adds without a daily lookup line', async () => {
    await renderPricing('en')

    for (const [name] of EN.plans) {
      const c = within(card(name))
      expect(c.getByText('Everything in Free')).toBeInTheDocument()
      expect(
        c.getByText('AI translation of sentences and in-context word meanings')
      ).toBeInTheDocument()
      expect(c.queryByText(/lookups? a day/i)).toBeNull()
    }
  })

  it('says what a credit buys', async () => {
    await renderPricing('en')

    expect(
      screen.getByText(/charged by length, from 1 credit per request/i)
    ).toBeInTheDocument()
  })

  it('labels the calls to action', async () => {
    await renderPricing('en')

    expect(screen.getByRole('link', { name: 'Get started' })).toBeVisible()
    expect(screen.getAllByRole('link', { name: 'Subscribe' })).toHaveLength(3)
    expect(screen.getAllByRole('link', { name: 'Buy' })).toHaveLength(3)
  })

  it('links the pricing note to the English refund and terms pages', async () => {
    await renderPricing('en')

    const note = screen.getByText(/Prices in US dollars/)
    expect(
      within(note).getByRole('link', { name: 'Refund Policy' })
    ).toHaveAttribute('href', '/refund')
    expect(
      within(note).getByRole('link', { name: 'Terms of Service' })
    ).toHaveAttribute('href', '/terms')
  })
})

describe('/pricing in Chinese', () => {
  it('has the headings and intro', async () => {
    await renderPricing('zh')

    expect(
      screen.getByRole('heading', { level: 1, name: '价格' })
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '订阅' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '充值' })).toBeInTheDocument()
  })

  it('formats the API-fed free daily lookup quota and trial terms', async () => {
    stubApiResponses({
      'free-daily-lookup-limit': { body: { free_daily_lookup_limit: 2345 } },
      'trial-terms': { body: { amount: 100, ttl_days: 30 } },
    })
    await renderPricing('zh')

    const c = within(card('免费版'))
    expect(c.getByText(/每日查词配额.*2,345/)).toBeInTheDocument()
    expect(c.getByText(/100 试用积分.*30 天/)).toBeInTheDocument()
  })

  it('falls back to the no-number copy and no trial line', async () => {
    await renderPricing('zh')

    const c = within(card('免费版'))
    expect(
      c.getByText('点击任意单词查看词典释义，设有每日查词配额')
    ).toBeInTheDocument()
    expect(c.queryByText(/\d.*试用积分/)).toBeNull()
  })

  it('links the pricing note to the Chinese refund and terms pages', async () => {
    await renderPricing('zh')

    const note = screen.getByText(/美元/)
    expect(
      within(note).getByRole('link', { name: '退款政策' })
    ).toHaveAttribute('href', '/zh/refund')
    expect(
      within(note).getByRole('link', { name: '用户协议' })
    ).toHaveAttribute('href', '/zh/terms')
  })

  it('labels the calls to action in Chinese', async () => {
    await renderPricing('zh')

    expect(screen.getAllByRole('link', { name: '订阅' })).toHaveLength(3)
    expect(screen.getAllByRole('link', { name: '购买' })).toHaveLength(3)
  })
})

describe.each(['en', 'zh'] as const)('/pricing CTAs in %s', (locale) => {
  const labels =
    locale === 'en'
      ? { free: 'Get started', sub: 'Subscribe', topup: 'Buy' }
      : { free: '开始使用', sub: '订阅', topup: '购买' }

  it.each([
    [false, '/sign-up?redirect_url=%2Fbilling'],
    [true, '/billing'],
  ])(
    'points every Free, subscription and top-up CTA correctly (signed in: %s)',
    async (isSignedIn, href) => {
      mockUseAuth.mockReturnValue({ isSignedIn })
      await renderPricing(locale)

      for (const [name, count] of [
        [labels.free, 1],
        [labels.sub, 3],
        [labels.topup, 3],
      ] as const) {
        const ctas = await screen.findAllByRole('link', { name })
        expect(ctas).toHaveLength(count)
        for (const cta of ctas) expect(cta).toHaveAttribute('href', href)
      }
    }
  )
})

describe('/pricing metadata', () => {
  it('is English with its own canonical and both language alternates', async () => {
    const metadata = await generateMetadata(params('en'))

    expect(metadata.title).toBe('Pricing — Catglish')
    expect(metadata.description).toMatch(
      /Paid plans add monthly AI translation credits\./
    )
    expect(metadata.description).not.toMatch(/higher daily lookup limit/i)
    expect(metadata.alternates).toEqual({
      canonical: '/pricing',
      languages: { en: '/pricing', zh: '/zh/pricing' },
    })
  })

  it('is Chinese with its own canonical and both language alternates', async () => {
    const metadata = await generateMetadata(params('zh'))

    expect(metadata.title).toBe('价格 — Catglish')
    expect(metadata.description).toMatch(/Catglish/)
    expect(metadata.description).toMatch(/积分/)
    expect(metadata.alternates).toEqual({
      canonical: '/zh/pricing',
      languages: { en: '/pricing', zh: '/zh/pricing' },
    })
  })
})

describe('pricingCtaHref', () => {
  it('routes a signed-out visitor through sign-up back to /billing', () => {
    expect(pricingCtaHref(false)).toBe('/sign-up?redirect_url=%2Fbilling')
  })

  it('routes a signed-in viewer to /billing', () => {
    expect(pricingCtaHref(true)).toBe('/billing')
  })
})
