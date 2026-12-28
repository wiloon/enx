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
import LandingPage from '@/app/[locale]/page'
import HowItWorks from '../HowItWorks'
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
    renderWithIntl(<LandingPage />, language)
    const main = screen.getByRole('main')
    const notes = within(main).getAllByText(comingSoon)
    expect(notes).toHaveLength(2)
    for (const el of notes) {
      expect(el.closest('a')).toBeNull()
    }
    expect(hrefs(main).join(' ')).not.toMatch(
      /chromewebstore|\/app|\/reader\/sample/
    )
    expect(main.textContent).not.toMatch(/\$|US\$/)
  })

  it('shows the same-origin poster and renders no video', () => {
    renderWithIntl(<LandingPage />, language)
    const main = screen.getByRole('main')
    expect(main.querySelector('video')).toBeNull()
    const description =
      language === 'en'
        ? 'In an English article, selecting “steep” opens its Chinese definition'
        : '在英文文章中点击 steep，浮层显示中文释义“陡峭的”'
    expect(
      within(main).getByRole('img', { name: description })
    ).toHaveAttribute('src', '/landing/cn-reading-demo.webp')
    expect(main.innerHTML).not.toContain('media.catglish.com')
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

it.each([
  ['en', 'Main', 'Open menu', 'Menu', ['Features', 'How it works', 'Pricing']],
  ['zh', '主导航', '打开菜单', '菜单', ['功能', '使用方法', '价格']],
] as const)(
  'keeps the China review links in the desktop nav and menu (%s)',
  (language, mainNav, openMenu, menu, links) => {
    renderWithIntl(<SiteHeader />, language)
    fireEvent.click(screen.getByRole('button', { name: openMenu }))
    for (const [name, expected] of [
      [mainNav, links],
      [menu, [...links, 'GitHub']],
    ] as const) {
      const nav = screen.getByRole('navigation', { name })
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.textContent)
      ).toEqual(expected)
    }
  }
)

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
