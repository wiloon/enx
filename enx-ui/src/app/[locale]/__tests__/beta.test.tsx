import { fireEvent, screen, within } from '@testing-library/react'
import BetaPage from '../beta/page'
import { renderWithIntl } from '@/test-utils/intl'
import { LEGAL } from '@/lib/legal'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import en from '../../../../messages/en.json'
import zh from '../../../../messages/zh.json'

jest.mock('@/auth/context', () =>
  jest.requireActual('@/test-utils/signedOutAuth')
)

jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

const renderBeta = async (locale: 'en' | 'zh') => {
  const ui = await BetaPage({ params: Promise.resolve({ locale }) } as never)
  return renderWithIntl(ui, locale)
}

const messages = { en, zh }

afterEach(() => jest.restoreAllMocks())

const COPY = {
  en: {
    headings: [
      'What the beta is',
      'What you get when you join',
      'How to install the extension',
      'How to send feedback',
      'How feedback is rewarded',
      'Who can join',
    ],
    title: 'Catglish Beta',
    credits:
      'Free credits are added to your account as soon as you join. You can use them for all AI features.',
    intro:
      "Catglish is in beta. We're inviting a small group of users to try Catglish and get early access to new features. In return, we ask for honest feedback.",
    founding: /beta testers will get a founding-member thank-you/,
    telegram: /you'll get an email with a link to the tester group on Telegram/,
    install: "can't be found by searching the Chrome Web Store",
    installLinks: ['setup guide', 'install help page'],
    badge: /A Beta Tester badge shows on your account/,
    same: /Everyone who joins gets the same, whether or not they already subscribe/,
    reward: [
      /active beta members/,
      /Once a month/,
      /We decide whether to award credits and how many, up to 300 credits per tester each month/,
      /Bonus credits never expire/,
      /change or end the program at any time. You keep any credits already awarded/,
    ],
    channels: [
      "“Send feedback” in the extension's toolbar popup.",
      /“Send feedback” in the website's account menu/,
      /Email/,
    ],
  },
  zh: {
    headings: [
      '内测是什么',
      '加入后你能获得什么',
      '如何安装扩展',
      '如何提交反馈',
      '反馈如何获得奖励',
      '谁可以加入',
    ],
    title: 'Catglish 内测',
    credits: '加入后立即发放免费积分到你的账户。这些积分可用于所有 AI 功能。',
    intro:
      'Catglish 正处于内测阶段。我们邀请一小群用户试用 Catglish，并抢先体验新功能。作为回报，我们希望得到你的真实反馈。',
    founding: /内测用户将获得创始成员致谢/,
    telegram: /内含测试者 Telegram 群的链接/,
    install: '在 Chrome 应用商店搜索不到 Catglish',
    installLinks: ['安装指南', '安装帮助页'],
    badge: /你的账户会显示 Beta Tester 徽章/,
    same: /所有加入的人获得的内容都一样，无论是否已经订阅/,
    reward: [
      /活跃内测成员/,
      /每月一次/,
      /每位测试者每月最多 300 积分/,
      /额外积分永不过期/,
      /随时调整或终止该计划。已发放的积分你仍然保留/,
    ],
    channels: [
      '扩展工具栏弹窗中的“发送反馈”（Send feedback）。',
      /网站账户菜单中的“发送反馈”（Send feedback）、页脚中的“发送反馈”，以及每个帮助页末尾的“发送反馈”（Send feedback）。/,
      /发送邮件/,
    ],
  },
} as const

// The website line depends on the edition: the China deployment redirects
// /account and /help to /, so there it names only the footer. Its default
// language is unprefixed (zh), so /beta is Chinese and /en/beta English.
describe.each([
  [
    'global',
    'en',
    "“Send feedback” in the website's account menu, “Contact the footer team” in the site footer and “Send feedback” at the end of every help page.",
  ],
  [
    'global',
    'zh',
    '网站账户菜单中的“发送反馈”（Send feedback）、页脚中的“Contact the footer team”，以及每个帮助页末尾的“发送反馈”（Send feedback）。',
  ],
  ['cn', 'zh', '网站页脚中的“Contact the footer team”。'],
  ['cn', 'en', "“Contact the footer team” in the website's footer."],
] as const)(
  'the website feedback line (%s edition, %s)',
  (edition, locale, expected) => {
    beforeEach(() =>
      setRuntimeEnv(
        edition === 'cn'
          ? { EDITION: 'cn', UI_DEFAULT_LANGUAGE: 'zh' }
          : { EDITION: 'global' }
      )
    )
    afterEach(() => setRuntimeEnv({}))

    it('uses the footer button label in the website feedback line', async () => {
      jest.replaceProperty(
        messages[locale].SiteFooter,
        'sendFeedback',
        'Contact the footer team'
      )
      await renderBeta(locale)

      const [extension, website] = within(
        screen.getByRole('main')
      ).getAllByRole('listitem')
      expect(website.textContent).toBe(expected)
      expect(extension.textContent).toBe(COPY[locale].channels[0])

      const button = within(screen.getByRole('contentinfo')).getByRole(
        'button',
        {
          name: 'Contact the footer team',
        }
      )
      fireEvent.click(button)
      expect(
        screen.getByRole('dialog', {
          name: locale === 'zh' ? '发送反馈' : 'Send feedback',
        })
      ).toBeInTheDocument()
    })
  }
)

it.each([
  [
    'en',
    "“Contact the account team” in the website's account menu",
    '“Contact the Help team” at the end of every help page',
  ],
  [
    'zh',
    '网站账户菜单中的“发送反馈”（Contact the account team）',
    '每个帮助页末尾的“发送反馈”（Contact the Help team）',
  ],
] as const)(
  'uses the English account-menu and Help button labels on the global beta page (%s)',
  async (locale, accountPhrase, helpPhrase) => {
    jest.replaceProperty(
      en.FeedbackControls,
      'accountMenu',
      'Contact the account team'
    )
    jest.replaceProperty(en.FeedbackControls, 'help', 'Contact the Help team')
    await renderBeta(locale)

    const [, website] = within(screen.getByRole('main')).getAllByRole(
      'listitem'
    )
    expect(website).toHaveTextContent(accountPhrase)
    expect(website).toHaveTextContent(helpPhrase)
  }
)

describe.each(['en', 'zh'] as const)('the beta page (%s)', (locale) => {
  const copy = COPY[locale]

  it('is one <main> in the page language with the title and the five sections in order', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main).toHaveAttribute('lang', locale)
    expect(
      within(main).getByRole('heading', { level: 1, name: copy.title })
    ).toBeInTheDocument()
    expect(
      within(main)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent)
    ).toEqual(copy.headings)
  })

  it('explains the join credits and the feedback reward rules', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main).toHaveTextContent(copy.intro)
    expect(main).toHaveTextContent(copy.credits)
    expect(main).not.toHaveTextContent(/Pro/)
    expect(main).not.toHaveTextContent(/Each beta round|每一轮内测各自/)
    expect(main).not.toHaveTextContent(/They never expire|这些积分永不过期/)
    expect(main).toHaveTextContent(copy.founding)
    expect(main).toHaveTextContent(copy.badge)
    expect(main).toHaveTextContent(copy.same)
    for (const rule of copy.reward) expect(main).toHaveTextContent(rule)
  })

  it('lists the feedback channels in order, ending with the support mailto link', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    const items = within(main).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    copy.channels.forEach((channel, i) =>
      expect(items[i]).toHaveTextContent(channel)
    )
    expect(
      within(items[2]).getByRole('link', { name: LEGAL.contactEmail })
    ).toHaveAttribute('href', `mailto:${LEGAL.contactEmail}`)
  })

  // /welcome and /help/install have no language prefix (they follow the
  // visitor's language choice, ADR-096 Decision 4), so hrefInUiLanguage
  // leaves both paths as they are in either language.
  it('explains where to install the unlisted extension, linking the guides', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')
    const prefix = ''

    expect(main).toHaveTextContent(copy.install)
    const [welcome, help] = copy.installLinks.map((name) =>
      within(main).getByRole('link', { name })
    )
    expect(welcome).toHaveAttribute('href', `${prefix}/welcome`)
    expect(help).toHaveAttribute('href', `${prefix}/help/install`)
  })

  it('tells the tester about the Telegram group by email, without a group link', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main).toHaveTextContent(copy.telegram)
    expect(main.querySelector('a[href*="t.me"]')).toBeNull()
  })

  it('carries no number but the monthly feedback cap', async () => {
    await renderBeta(locale)
    const main = screen.getByRole('main')

    expect(main.textContent?.match(/\d+/g)).toEqual(['300'])
  })
})
