import { fireEvent, screen, within } from '@testing-library/react'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { SITE } from '@/lib/site'
import { renderWithIntl } from '@/test-utils/intl'

// The header and footer read UI messages (ADR-096); English unless a test
// says otherwise.
const render = (ui: React.ReactElement) => renderWithIntl(ui)

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

const mockUseAuth = jest.fn((): { isLoaded: boolean; isSignedIn: boolean } =>
  jest.requireActual('@/test-utils/signedOutAuth').useAuthContext()
)
jest.mock('@/auth/context', () => ({
  useAuthContext: () => mockUseAuth(),
}))

const mockExtensionStatus = jest.fn(() => 'not-installed')
jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => mockExtensionStatus(),
}))

import HeaderAuthLinks from '../HeaderAuthLinks'
import Hero from '../Hero'
import DemoVideo from '../DemoVideo'
import FeatureSection from '../FeatureSection'
import Comparison from '../Comparison'
import InstallCTA from '../InstallCTA'
import HowItWorks from '../HowItWorks'
import SiteFooter from '../SiteFooter'
import SiteHeader from '../SiteHeader'

jest.mock('@/lib/site', () => {
  const actual = jest.requireActual('@/lib/site')
  return { SITE: { ...actual.SITE } }
})

// `as const` in src/lib/site.ts narrows each value to a string literal; these
// tests swap in other strings, so widen to `string` as well as dropping readonly.
const mutableSite = SITE as unknown as Record<keyof typeof SITE, string>
const original = { ...SITE }

it('speaks Chinese in the header on a Chinese page, with the language switch', () => {
  renderWithIntl(<SiteHeader />, 'zh')

  const main = screen.getByRole('navigation', { name: '主导航' })
  expect(within(main).getByRole('link', { name: '帮助' })).toHaveAttribute(
    'href',
    '/help'
  )
  expect(screen.getByRole('link', { name: '登录' })).toBeInTheDocument()
  // The bar offers the other language; the menu lists both.
  expect(screen.getByRole('button', { name: 'English' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '打开菜单' }))
  const menu = screen.getByRole('navigation', { name: '菜单' })
  expect(
    within(menu).getByRole('group', { name: '界面语言' })
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '关闭菜单' })).toBeInTheDocument()
})

// ADR-096: the Pricing link of every navigation surface keeps the page's
// language; the other section links have one URL.
describe.each([
  ['en', 'Pricing', '/pricing', 'Open menu', '/#features'],
  ['zh', '价格', '/zh/pricing', '打开菜单', '/zh#features'],
] as const)(
  'Pricing links in %s',
  (language, label, href, openMenu, features) => {
    it('points the desktop header link at the same-language pricing page', () => {
      renderWithIntl(<SiteHeader />, language)
      const main = screen.getByRole('navigation', {
        name: language === 'en' ? 'Main' : '主导航',
      })
      expect(within(main).getByRole('link', { name: label })).toHaveAttribute(
        'href',
        href
      )
      expect(
        within(main).getByRole('link', {
          name: language === 'en' ? 'Features' : '功能',
        })
      ).toHaveAttribute('href', features)
      // Help has no Chinese version yet: its URL is unprefixed on /zh pages.
      expect(
        within(main).getByRole('link', {
          name: language === 'en' ? 'Help' : '帮助',
        })
      ).toHaveAttribute('href', '/help')
    })

    it('points the mobile menu link at the same-language pricing page', () => {
      renderWithIntl(<SiteHeader />, language)
      fireEvent.click(screen.getByRole('button', { name: openMenu }))
      const menu = screen.getByRole('navigation', {
        name: language === 'en' ? 'Menu' : '菜单',
      })
      expect(within(menu).getByRole('link', { name: label })).toHaveAttribute(
        'href',
        href
      )
      expect(
        within(menu).getByRole('link', {
          name: language === 'en' ? 'Features' : '功能',
        })
      ).toHaveAttribute('href', features)
    })

    it('points the footer link at the same-language pricing page', () => {
      renderWithIntl(<SiteFooter />, language)
      expect(screen.getByRole('link', { name: label })).toHaveAttribute(
        'href',
        href
      )
    })
  }
)

it('offers public Help from the site header and footer', () => {
  const { unmount } = render(<SiteHeader />)
  expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute(
    'href',
    '/help'
  )
  unmount()
  render(<SiteFooter />)
  expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute(
    'href',
    '/help'
  )
})
afterEach(() => {
  setRuntimeEnv({})
  Object.assign(mutableSite, original)
  mockExtensionStatus.mockReturnValue('not-installed')
})

describe('HeaderAuthLinks', () => {
  beforeEach(() =>
    mockUseAuth.mockReturnValue({ isLoaded: true, isSignedIn: false })
  )

  it('shows a spinner, not "Sign in", while Clerk is still loading', () => {
    mockUseAuth.mockReturnValue({ isLoaded: false, isSignedIn: false })
    render(<HeaderAuthLinks />)
    expect(screen.getByRole('status')).toHaveAccessibleName(
      'Checking sign-in status'
    )
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows "Sign in" pointing at /app when signed out', async () => {
    render(<HeaderAuthLinks />)
    const link = await screen.findByRole('link', { name: 'Sign in' })
    expect(link).toHaveAttribute('href', '/app')
  })

  it('shows "Go to app" when Clerk reports a signed-in viewer', async () => {
    mockUseAuth.mockReturnValue({ isLoaded: true, isSignedIn: true })
    render(<HeaderAuthLinks />)
    expect(
      await screen.findByRole('link', { name: 'Go to app' })
    ).toBeInTheDocument()
  })
})

describe('Hero', () => {
  it('leads with reading English in English, and help only where stuck', () => {
    render(<Hero />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Read English in English'
    )
    expect(
      screen.getByText(
        "Get help only where you're stuck. Looked-up words come back underlined."
      )
    ).toBeInTheDocument()
  })

  it('links the primary CTA to the Chrome Web Store', () => {
    render(<Hero />)
    const cta = screen.getByRole('link', { name: /add to chrome/i })
    expect(cta).toHaveAttribute('href', SITE.chromeWebStoreUrl)
  })

  it('points a visitor without the extension at how it works, not the sample', () => {
    render(<Hero />)
    expect(
      screen.getByRole('link', { name: 'See how it works' })
    ).toHaveAttribute('href', '#how-it-works')
    // Lookups need the extension, so the sample would do nothing yet.
    expect(
      screen.queryByRole('link', { name: 'Try it on a sample article' })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['en', 'en', 'Try it on a sample article'],
    ['zh', 'en', '在示例文章上试试'],
    ['en', 'zh', 'Try it on a sample article'],
    ['zh', 'zh', '在示例文章上试试'],
  ] as const)(
    'offers the %s sample link under %s default',
    (language, defaultLanguage, label) => {
      setRuntimeEnv({ UI_DEFAULT_LANGUAGE: defaultLanguage })
      mockExtensionStatus.mockReturnValue('installed')
      renderWithIntl(<Hero />, language)
      expect(screen.getByRole('link', { name: label })).toHaveAttribute(
        'href',
        `/reader/sample?source=landing&lang=${language}`
      )
    }
  )

  it('has no extra Chinese line on the English page', () => {
    render(<Hero />)
    expect(screen.queryByText('用英文读懂英文')).not.toBeInTheDocument()
  })

  it('keeps the English headline on the Chinese page, with the Chinese line under it', () => {
    renderWithIntl(<Hero />, 'zh')
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toHaveTextContent('Read English in English')
    expect(h1).toHaveAttribute('lang', 'en')
    const gloss = screen.getByText('用英文读懂英文')
    expect(gloss).toHaveAttribute('lang', 'zh-Hans')
    expect(gloss).not.toBe(h1)
    // Directly under the heading, then the subtitle.
    expect(h1.nextElementSibling).toBe(gloss)
    expect(gloss.nextElementSibling).toHaveTextContent(
      '只在卡住的地方给你帮助。查过的词，下次遇到会带着下划线。'
    )
  })

  it('speaks Chinese in the Chinese hero, with the price on the same plan path and a /zh pricing link', () => {
    renderWithIntl(<Hero />, 'zh')
    expect(screen.getByText(/套餐/)).toHaveTextContent(
      '免费使用 · AI 翻译套餐 US$3.99/月起 · 查看价格'
    )
    expect(screen.getByRole('link', { name: '查看价格' })).toHaveAttribute(
      'href',
      '/zh/pricing'
    )
    expect(
      screen.getByRole('link', { name: /免费添加到 Chrome/ })
    ).toHaveAttribute('href', SITE.chromeWebStoreUrl)
    expect(screen.getByRole('link', { name: '看看怎么用' })).toHaveAttribute(
      'href',
      '#how-it-works'
    )
  })

  it('keeps the subtitle to one short line', () => {
    render(<Hero />)
    expect(
      screen.getByText(
        "Get help only where you're stuck. Looked-up words come back underlined."
      ).textContent!.length
    ).toBeLessThan(80)
  })

  it('offers neither the store CTA nor "Go to app" while extension detection is pending', () => {
    mockExtensionStatus.mockReturnValue('unknown')
    render(<Hero />)
    expect(
      screen.queryByRole('link', { name: /add to chrome/i })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Go to app' })
    ).not.toBeInTheDocument()
  })

  it('swaps the store CTA for "Go to app" when the extension is installed', () => {
    mockExtensionStatus.mockReturnValue('installed')
    render(<Hero />)
    expect(
      screen.queryByRole('link', { name: /add to chrome/i })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to app' })).toHaveAttribute(
      'href',
      SITE.appPath
    )
  })

  it('quotes the cheapest plan in English and links to /pricing', () => {
    render(<Hero />)
    expect(screen.getByText(/plans from/)).toHaveTextContent(
      'Free to use · AI translation plans from $3.99/mo · See pricing'
    )
    expect(screen.getByRole('link', { name: 'See pricing' })).toHaveAttribute(
      'href',
      '/pricing'
    )
  })
})

describe('DemoVideo', () => {
  it('renders a poster and "Demo coming soon" (no media element) when no url is set', () => {
    mutableSite.demoVideoUrl = ''
    const { container } = render(<DemoVideo />)
    expect(screen.getByText('Demo coming soon')).toBeInTheDocument()
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
  })

  describe('with an mp4 url', () => {
    let play: jest.SpyInstance
    const setReducedMotion = (reduce: boolean) => {
      window.matchMedia = jest.fn().mockImplementation((query: string) => ({
        matches: reduce && query === '(prefers-reduced-motion: reduce)',
        media: query,
      }))
    }

    beforeEach(() => {
      mutableSite.demoVideoUrl = 'https://example.com/demo.mp4'
      // jsdom has no media playback; play() would throw "not implemented".
      play = jest
        .spyOn(HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined)
    })
    afterEach(() => play.mockRestore())

    it('renders a <video> with preload="none" and a poster', () => {
      setReducedMotion(false)
      const { container } = render(<DemoVideo />)
      const video = container.querySelector('video')
      expect(video).not.toBeNull()
      expect(video).toHaveAttribute('preload', 'none')
      expect(video).toHaveAttribute('poster', SITE.demoPoster)
    })

    it('plays muted, looped and inline with no controls', () => {
      setReducedMotion(false)
      const { container } = render(<DemoVideo />)
      const video = container.querySelector('video') as HTMLVideoElement
      expect(play).toHaveBeenCalled()
      expect(video.muted).toBe(true)
      expect(video.loop).toBe(true)
      expect(video).toHaveAttribute('playsinline')
      expect(video).not.toHaveAttribute('controls')
    })

    it('stays on the poster with controls under prefers-reduced-motion', () => {
      setReducedMotion(true)
      const { container } = render(<DemoVideo />)
      const video = container.querySelector('video') as HTMLVideoElement
      expect(play).not.toHaveBeenCalled()
      expect(video).toHaveAttribute('controls')
    })
  })
})

describe('FeatureSection', () => {
  it('leads with what sets Catglish apart and covers only the reading features', () => {
    render(<FeatureSection />)
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    ).toEqual([
      'Looked-up words come back underlined',
      'What a word means in this sentence',
      'Click any word for its meaning',
      'Select a sentence to translate it',
    ])
    // Rephrase is a writing tool; it is explained in Help, not here.
    expect(screen.queryByText(/idiomatic/i)).not.toBeInTheDocument()
    expect(
      screen.getAllByRole('img').map((img) => img.getAttribute('src'))
    ).toEqual([
      '/landing/word-highlight-illustration.webp',
      '/landing/in-context-meaning.svg',
      '/landing/click-word-illustration.webp',
      '/landing/translate-sentence.png',
    ])
  })

  it('explains the meaning in this sentence, with its illustration', () => {
    render(<FeatureSection />)
    expect(
      screen.getByText(
        "A dictionary entry lists every meaning a word can have. Click a word and Catglish also tells you which one fits the sentence you are reading, so you don't have to guess."
      )
    ).toBeInTheDocument()
    const img = screen.getByRole('img', {
      name: 'A clicked word in a sentence, and the side panel showing the one meaning that fits this sentence',
    })
    expect(img).toHaveAttribute('src', '/landing/in-context-meaning.svg')
    expect(img).toHaveAttribute('width', '720')
    expect(img).toHaveAttribute('height', '440')
  })
})

describe('Comparison', () => {
  it('says how Catglish differs from two categories of tool', () => {
    render(<Comparison />)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'How Catglish is different'
    )
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    ).toEqual(['Not a lookup extension', 'Not a full-page translator'])
    expect(
      screen.getByText(
        'A lookup extension shows a definition and forgets the word when the popup closes. Catglish remembers every word you look up and underlines it the next time it appears, on any page.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'A full-page translator hands you a Chinese page, and you stop reading English. Catglish has no full-page translation, on purpose: the page stays in English and you translate only the sentence you are stuck on.'
      )
    ).toBeInTheDocument()
  })

  it('illustrates each difference', () => {
    render(<Comparison />)
    expect(
      screen
        .getAllByRole('img')
        .map((img) => [img.getAttribute('src'), img.getAttribute('alt')])
    ).toEqual([
      [
        '/landing/vs-lookup-extension.svg',
        'With a lookup extension the word looks like any other next time; with Catglish it comes back underlined',
      ],
      [
        '/landing/vs-full-page-translator.svg',
        'A full-page translator turns the page into Chinese; Catglish keeps it in English and translates one sentence',
      ],
    ])
  })

  it('lists no other apps and sends nobody away', () => {
    render(<Comparison />)
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByText(/users|ranked by/i)).not.toBeInTheDocument()
  })

  it('is the #compare target the header links to', () => {
    const { container } = render(<Comparison />)
    expect(container.querySelector('section')).toHaveAttribute('id', 'compare')
  })
})

describe('landing page in Chinese', () => {
  it('translates the section copy and the image alt text, keeping the illustrations', () => {
    mutableSite.demoVideoUrl = ''
    mutableSite.edgeAddonUrl = ''
    mutableSite.firefoxAddonUrl = ''
    const { container } = renderWithIntl(
      <>
        <FeatureSection />
        <Comparison />
        <HowItWorks />
        <InstallCTA />
        <DemoVideo />
      </>,
      'zh'
    )
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    ).toEqual([
      '查过的词会带着下划线回来',
      '这个词在这句话里是什么意思',
      '点任意单词，看它的意思',
      '选中句子，翻译它',
      '不是查词插件',
      '不是整页翻译器',
      '添加扩展',
      '用 Catglish 阅读',
      '放心读',
    ])
    expect(
      screen
        .getAllByRole('img')
        .map((img) => [img.getAttribute('src'), img.getAttribute('alt')])
    ).toContainEqual([
      '/landing/vs-full-page-translator.svg',
      '整页翻译器把页面变成中文；Catglish 让页面保持英文，只翻译一句话',
    ])
    expect(screen.getByText('Edge和Firefox即将推出。')).toBeInTheDocument()
    expect(screen.getByText('演示视频即将上线')).toBeInTheDocument()
    // The chip is the extension's own button label, so it keeps its name.
    expect(container.querySelector('#how-it-works')).toHaveTextContent(
      '再点 Read with Catglish（用 Catglish 阅读）按钮'
    )
    expect(screen.getByText('Read with Catglish')).toHaveAttribute('lang', 'en')
  })
})

describe('HowItWorks', () => {
  it('tells new users to pin the icon, which Chrome hides by default', () => {
    render(<HowItWorks />)
    expect(screen.getByText(/pin the Catglish icon/i)).toBeInTheDocument()
  })
})

describe('InstallCTA', () => {
  it('links Add to Chrome to the store for a visitor without the extension', () => {
    render(<InstallCTA />)
    expect(screen.getByRole('link', { name: 'Add to Chrome' })).toHaveAttribute(
      'href',
      SITE.chromeWebStoreUrl
    )
  })

  it('swaps Add to Chrome for "Go to app" once the extension is installed', () => {
    mockExtensionStatus.mockReturnValue('installed')
    render(<InstallCTA />)
    expect(
      screen.queryByRole('link', { name: 'Add to Chrome' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to app' })).toHaveAttribute(
      'href',
      SITE.appPath
    )
  })

  it('names browsers with no store url as plain text, not as buttons', () => {
    mutableSite.edgeAddonUrl = ''
    mutableSite.firefoxAddonUrl = ''
    render(<InstallCTA />)
    expect(
      screen.getByText('Edge and Firefox coming soon.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /edge|firefox/i })).toBeNull()
  })
})

describe('SiteFooter', () => {
  it('does not link to routes that do not exist yet', () => {
    render(<SiteFooter />)
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'))
    // /privacy, /terms and /refund were on this list until the pages were
    // written (LAUNCH-CHECKLIST §6.2); they now exist and are asserted in
    // app/__tests__/legal.test.tsx instead. /pricing left it with §7.3.
    for (const dead of ['/docs', '/changelog']) {
      expect(hrefs).not.toContain(dead)
    }
  })

  it('shows the logo mark next to the product name', () => {
    render(<SiteFooter />)
    expect(screen.getByTestId('logo-mark')).toBeInTheDocument()
  })

  it('links to the public pricing page', () => {
    render(<SiteFooter />)
    expect(screen.getByRole('link', { name: 'Pricing' })).toHaveAttribute(
      'href',
      '/pricing'
    )
  })

  it('links to the data sources page', () => {
    render(<SiteFooter />)
    expect(screen.getByRole('link', { name: 'Data sources' })).toHaveAttribute(
      'href',
      '/data-sources'
    )
  })
})

describe('SiteHeader', () => {
  it('shows the release-stage badge next to the logo', () => {
    render(<SiteHeader />)
    expect(screen.getByRole('link', { name: /Catglish Beta/ })).toHaveAttribute(
      'href',
      '/'
    )
  })

  it('draws the logo mark beside the name, hidden from assistive tech', () => {
    render(<SiteHeader />)
    const home = screen.getByRole('link', { name: /Catglish Beta/ })
    const mark = within(home).getByTestId('logo-mark')
    expect(mark).toHaveAttribute('aria-hidden')
  })

  it('drops the badge when no stage is set', () => {
    mutableSite.stage = ''
    render(<SiteHeader />)
    expect(screen.queryByText('Beta')).not.toBeInTheDocument()
  })

  it('links to /pricing, and roots section links at / so they work off the landing page', () => {
    render(<SiteHeader />)
    expect(screen.getByRole('link', { name: 'Pricing' })).toHaveAttribute(
      'href',
      '/pricing'
    )
    expect(screen.getByRole('link', { name: 'Features' })).toHaveAttribute(
      'href',
      '/#features'
    )
  })

  it('links to the GitHub repository with an icon beside Sign in, in a new tab', () => {
    render(<SiteHeader />)
    const link = screen.getByRole('link', { name: 'GitHub' })
    expect(link).toHaveAttribute('href', SITE.githubUrl)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveTextContent('')
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(within(nav).queryByRole('link', { name: 'GitHub' })).toBeNull()
  })

  it('lists Help with the other section links and leaves installing to the CTA', () => {
    render(<SiteHeader />)
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent)
    ).toEqual(['Features', 'How it works', 'Pricing', 'Why Catglish', 'Help'])
  })

  it('points "Why Catglish" at the comparison section, in the bar and the menu', () => {
    render(<SiteHeader />)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    for (const name of ['Main', 'Menu']) {
      const nav = screen.getByRole('navigation', { name })
      expect(
        within(nav).getByRole('link', { name: 'Why Catglish' })
      ).toHaveAttribute('href', '/#compare')
    }
  })

  describe('mobile menu', () => {
    it('opens a menu with the section links and GitHub', () => {
      render(<SiteHeader />)
      const toggle = screen.getByRole('button', { name: 'Open menu' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('navigation', { name: 'Menu' })).toBeNull()

      fireEvent.click(toggle)

      expect(
        screen.getByRole('button', { name: 'Close menu' })
      ).toHaveAttribute('aria-expanded', 'true')
      const menu = screen.getByRole('navigation', { name: 'Menu' })
      expect(
        within(menu)
          .getAllByRole('link')
          .map((a) => a.textContent)
      ).toEqual([
        'Features',
        'How it works',
        'Pricing',
        'Why Catglish',
        'Help',
        'GitHub',
        // The bar has no room for the CTA on a phone, so the menu carries it.
        'Add to Chrome',
      ])
    })

    it('closes when a link is chosen, so a same-page anchor is not hidden behind it', () => {
      render(<SiteHeader />)
      fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
      const menu = screen.getByRole('navigation', { name: 'Menu' })
      fireEvent.click(within(menu).getByRole('link', { name: 'Features' }))
      expect(screen.queryByRole('navigation', { name: 'Menu' })).toBeNull()
    })

    it('closes on Escape and hands focus back to the toggle', () => {
      render(<SiteHeader />)
      fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('navigation', { name: 'Menu' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Open menu' })).toHaveFocus()
    })
  })

  it('shows "Add to Chrome" until the extension is detected as installed', () => {
    const { unmount } = render(<SiteHeader />)
    expect(screen.getByRole('link', { name: 'Add to Chrome' })).toHaveAttribute(
      'href',
      SITE.chromeWebStoreUrl
    )
    unmount()

    mockExtensionStatus.mockReturnValue('installed')
    render(<SiteHeader />)
    expect(
      screen.queryByRole('link', { name: 'Add to Chrome' })
    ).not.toBeInTheDocument()
  })

  it('offers no "Add to Chrome" link while the extension check is pending', () => {
    mockExtensionStatus.mockReturnValue('unknown')
    render(<SiteHeader />)
    expect(
      screen.queryByRole('link', { name: 'Add to Chrome' })
    ).not.toBeInTheDocument()
  })
})
