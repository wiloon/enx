import { fireEvent, screen, within } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

jest.mock('@/auth/context', () =>
  jest.requireActual('@/test-utils/signedOutAuth')
)

jest.mock('next-intl/server', () =>
  jest.requireActual('@/test-utils/serverIntl')
)

// The condition that exposes the sample-reader link on the global home page.
jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'installed',
}))

import CnPricingView from '@/app/[locale]/pricing/CnPricingView'
import DemoVideo from '../DemoVideo'
import Hero from '../Hero'
import HowItWorks from '../HowItWorks'
import InstallCTA from '../InstallCTA'
import SiteHeader from '../SiteHeader'
import SiteFooter from '../SiteFooter'

beforeEach(() => setRuntimeEnv({ EDITION: 'cn', REVIEW_MODE: 'true' }))
afterEach(() => setRuntimeEnv({}))

const hrefs = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('a')).map((a) => a.getAttribute('href'))

describe.each([
  ['en', 'Browser extension coming soon'],
  ['zh', '浏览器扩展即将上线'],
] as const)('the China home page (%s)', (language, comingSoon) => {
  it('shows a non-link "extension coming soon" CTA and no store, app or sample link', () => {
    const { container } = renderWithIntl(
      <>
        <Hero />
        <InstallCTA />
      </>,
      language
    )
    expect(screen.getAllByText(comingSoon)).toHaveLength(2)
    for (const el of screen.getAllByText(comingSoon)) {
      expect(el.closest('a')).toBeNull()
    }
    expect(hrefs(container).join(' ')).not.toMatch(
      /chromewebstore|\/app|\/reader\/sample/
    )
    expect(container.textContent).not.toMatch(/\$|US\$/)
  })

  it('shows the same-origin poster and renders no video', () => {
    const { container } = renderWithIntl(<DemoVideo />, language)
    expect(container.querySelector('video')).toBeNull()
    const description =
      language === 'en'
        ? 'In an English article, selecting “steep” opens its Chinese definition'
        : '在英文文章中点击 steep，浮层显示中文释义“陡峭的”'
    expect(screen.getByRole('img', { name: description })).toHaveAttribute(
      'src',
      '/landing/cn-reading-demo.webp'
    )
    expect(container.innerHTML).not.toContain('media.catglish.com')
  })

  it('has no sign-in, help or store entry points in the header', () => {
    const { container } = renderWithIntl(<SiteHeader />, language)
    expect(hrefs(container).join(' ')).not.toMatch(
      /chromewebstore|\/app|\/help/
    )
    expect(
      screen.queryByRole('link', {
        name: language === 'en' ? 'Sign in' : '登录',
      })
    ).toBeNull()
  })
})

describe('the China how-it-works steps', () => {
  it.each([
    ['en', /Chrome Web Store/],
    ['zh', /Chrome 应用商店/],
  ] as const)(
    'do not send visitors to the web store (%s)',
    (language, store) => {
      const { container } = renderWithIntl(<HowItWorks />, language)
      expect(container.textContent).not.toMatch(store)
    }
  )
})

describe('the China pricing metadata', () => {
  it.each(['en', 'zh'] as const)(
    'describes no free plan, trial or subscription (%s)',
    async (language) => {
      const { generateMetadata } = await import('@/app/[locale]/pricing/page')
      const metadata = await generateMetadata({
        params: Promise.resolve({ locale: language }),
      } as never)
      expect(metadata.description).toMatch(/Catglish/)
      expect(metadata.description).toMatch(/¥|RMB|人民币/)
      expect(metadata.description).not.toMatch(
        /free|trial|subscription|monthly|免费|试用|订阅|每月/i
      )
    }
  )
})

describe.each([
  ['en', 'Purchase opening soon'],
  ['zh', '即将开放购买'],
] as const)('the China pricing page (%s)', (language, note) => {
  it('lists only the three RMB top-up tiers with their credits, and the purchase note', () => {
    const { container } = renderWithIntl(<CnPricingView />, language)
    const cards = Array.from(
      container.querySelectorAll('main .text-2xl.font-bold')
    )
    expect(cards.map((el) => el.textContent)).toEqual(['¥15', '¥35', '¥68'])
    expect(
      cards.map((el) => el.nextElementSibling?.textContent?.replace(/\D/g, ''))
    ).toEqual(['300', '750', '1500'])
    expect(screen.getByRole('status')).toHaveTextContent(note)
  })

  it('has no free or trial offer, subscription or buy button', () => {
    const { container } = renderWithIntl(<CnPricingView />, language)
    expect(within(screen.getByRole('main')).queryByRole('button')).toBeNull()
    expect(hrefs(container).join(' ')).not.toMatch(/sign-up|sign-in|\/app/)
    expect(container.textContent).not.toMatch(
      /\$|Free|trial|Subscribe|subscription|订阅|免费|试用/
    )
  })
})

it('offers auth and help with China Logto while keeping the store hidden', () => {
  setRuntimeEnv({ EDITION: 'cn' })
  const { container } = renderWithIntl(
    <>
      <SiteHeader />
      <SiteFooter />
    </>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument()
  expect(
    within(screen.getByRole('navigation', { name: 'Menu' })).getByRole('link', {
      name: 'Help',
    })
  ).toBeInTheDocument()
  expect(hrefs(container)).toContain('/app')
  expect(hrefs(container).join(' ')).not.toMatch(/chromewebstore/)
  expect(screen.getByRole('contentinfo')).toHaveTextContent(
    '辽ICP备2026029069号-1'
  )
})
