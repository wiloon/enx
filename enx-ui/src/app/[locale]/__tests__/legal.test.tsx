import '@/test-utils/catalogLabels'
import { screen, within } from '@testing-library/react'
import * as privacyRoute from '../privacy/page'
import * as termsRoute from '../terms/page'
import * as refundRoute from '../refund/page'
import * as dataSourcesRoute from '../data-sources/page'
import PrivacyPolicyPage from '../privacy/PrivacyEn'
import TermsPage from '../terms/TermsEn'
import RefundPolicyPage from '../refund/RefundEn'
import DataSourcesPage from '../data-sources/DataSourcesEn'
import PrivacyPolicyZhPage from '../privacy/PrivacyZh'
import TermsZhPage from '../terms/TermsZh'
import RefundPolicyZhPage from '../refund/RefundZh'
import DataSourcesZhPage from '../data-sources/DataSourcesZh'
import SiteFooter from '@/components/site/SiteFooter'
import { renderWithIntl } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { AI_PROVIDER, CN_LEGAL, LEGAL, SUBPROCESSORS } from '@/lib/legal'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import { SITE } from '@/lib/site'
import { AppDestinations as ChineseDestinations } from '../../../../messages/zh.json'

jest.mock('@/auth/context', () =>
  jest.requireActual('@/test-utils/signedOutAuth')
)

// The header's Chrome Store button asks whether the extension is installed;
// the real check resolves after render and has nothing to do with these pages.
jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

// The pages carry the site header and footer, which read UI messages.
const render = (ui: React.ReactElement) => renderWithIntl(ui)

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

// These pages are representations to users and to two review processes, so
// the tests are about the claims being present and internally consistent --
// not about layout.

// Provider and region names contain regex metacharacters -- "Amazon Bedrock
// (Anthropic's Claude)" is not a pattern.
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

describe('Privacy Policy', () => {
  // The Chinese policy names each button in Chinese, with the English label in
  // full-width parentheses where the control still shows English.
  it('names the buttons in Chinese in the Chinese policy', () => {
    renderWithIntl(<PrivacyPolicyZhPage />, 'zh')

    const main = screen.getByRole('main')
    for (const label of [
      '「发送反馈」（Send feedback）',
      '「发送报告」（Send report）',
      '「报告问题」（Report a problem）',
      `「${ChineseDestinations.savedPages}」（Saved Links）`,
      '「分享我的正文选择」（Share my article choices）',
    ]) {
      expect(main).toHaveTextContent(escapeRegExp(label))
    }
    expect(main.textContent).not.toMatch(/「(Send|Report a|Saved Links|Share)/)
  })

  it.each([
    ['English', PrivacyPolicyPage],
    ['Chinese route', PrivacyPolicyZhPage],
  ])(
    'discloses retained raw payment records on the %s page',
    (_locale, Page) => {
      const { container } = render(<Page />)

      const disclosure = screen.getByText(
        /including every webhook delivery with its full payload/
      )
      expect(disclosure).toHaveTextContent(
        /subscriptions, Stripe Customer ownership records, and the credit ledger/
      )
      expect(disclosure).toHaveTextContent(
        /billing, refunds and dispute handling, including after account deletion/
      )
      expect(disclosure).toHaveTextContent(
        /personal data such as your name, email address and billing details/
      )
      expect(container).not.toHaveTextContent(
        /none of which names you|no name or email attached|都不包含你的姓名或邮箱|不再关联任何姓名或邮箱/
      )
    }
  )

  // ADR-069: current extension versions load the review list and send no page
  // words; older versions still send them (until #598) and get word states
  // back, not definitions.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      /with older versions of the extension only, the list of individual words on the page, so we can return your review status for each \(not their definitions\)\. Current versions send no page words: they download your review list/,
      /return their definitions and your review status/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      /仅限旧版扩展：页面上的单词列表，以便我们返回每个词的复习状态（不含释义）。当前版本不发送页面上的单词，而是下载你的复习列表/,
      /返回每个词的释义和你的复习状态/,
    ],
  ])(
    'says only older extension versions send page words, on the %s page',
    (_locale, Page, transition, oldClaim) => {
      const { container } = render(<Page />)

      expect(container).toHaveTextContent(transition)
      expect(container).not.toHaveTextContent(oldClaim)
    }
  )

  // ADR-079: the daily lookup limit is read from a per-day usage counter;
  // lookup events only feed reading stats and active users.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      /Daily lookup usage: one count per day of how much of your daily lookup limit you used and how much was refused — never which words, and never on which page/,
      /^Lookup events:/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      /每日查词用量：每天一个计数，记录你用了多少每日查词上限、被拒了多少 —— 不含查的是哪些词，也不含在哪个页面/,
      /^查词事件：/,
    ],
  ])(
    'says the daily lookup limit comes from a daily usage count, on the %s page',
    (_locale, Page, usageRow, lookupEventsRow) => {
      render(<Page />)

      const row = screen.getByText(usageRow).closest('tr')
      expect(row).toHaveTextContent(
        /enforce your daily lookup limit|执行每日查词上限/
      )
      expect(row).toHaveTextContent(/At most 100 days|最多保留 100 天/)
      expect(
        screen.getByText(lookupEventsRow).closest('tr')
      ).not.toHaveTextContent(/daily lookup limit|每日查词上限/)
    }
  )

  // ADR-095: an anonymous lookup sends the word, a random device identifier
  // and the IP; the identifier is kept only as a hash for at most 2 days, and
  // enx-api writes the IP to neither its database nor its logs.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      /when you use Catglish without an account we receive the word you click, a random device identifier generated by the extension, and your IP address/i,
      /the identifier is stored only as a hash for at most 2 days/i,
      /we do not store your IP address in our database or application logs, and our hosting providers may process it to deliver the request/i,
      /^Anonymous lookup usage:/,
      /At most 2 days/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      /不登录账号使用 Catglish 时，我们会收到你点击的单词、扩展生成的随机设备标识，以及你的 IP 地址/,
      /这个标识只以哈希形式保存，最多 2 天/,
      /我们不会把你的 IP 地址存入数据库或应用日志，我们的托管服务商可能会为传送请求而处理它/,
      /^免登录查词用量：/,
      /最多保留 2 天/,
    ],
  ])(
    'discloses what a lookup without an account sends and keeps, on the %s page',
    (_locale, Page, received, hashed, ip, usageRow, kept) => {
      const { container } = render(<Page />)

      expect(container).toHaveTextContent(received)
      expect(container).toHaveTextContent(hashed)
      expect(container).toHaveTextContent(ip)
      expect(screen.getByText(usageRow).closest('tr')).toHaveTextContent(kept)
    }
  )

  // ADR-076: feedback is tied to the account, never expires, goes with the
  // account, and article-choice sharing is off until the user turns it on.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      [
        /Feedback you send us/,
        /linked to your account/,
        /not deleted automatically/,
        /deleted when you delete your account/,
        /off by default/,
        /feedback you sent/,
      ],
      /90 days|50 most recent reports|most recent 50 reports/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      [
        /你发给我们的反馈/,
        /关联你的账号/,
        /不会自动删除/,
        /注销账号时一并删除/,
        /默认关闭/,
        /你发送的反馈/,
      ],
      /90 天|最近 50 条/,
    ],
  ])(
    'discloses what feedback keeps and for how long, on the %s page',
    (_locale, Page, claims, oldClaim) => {
      const { container } = render(<Page />)

      for (const claim of claims) expect(container).toHaveTextContent(claim)
      expect(container).not.toHaveTextContent(oldClaim)
    }
  )

  // ADR-076 Decision 9: a definition report carries the word, its source and
  // language and the definition seen, and may send the cleaned address.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      /^Feedback you send us/,
      [
        /report a definition problem/,
        /the word, its definition source and language, and the definition you saw/,
      ],
      /never sent or stored either/,
      [/Report a problem/, /edit or clear it/],
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      /^你发给我们的反馈/,
      [/报告释义问题/, /单词、释义来源和语言，以及你看到的释义/],
      /页面的网址和标题也从不发送/,
      [/「报告问题」（Report a problem）/, /修改或清空/],
    ],
  ])(
    'discloses definition reports in the feedback row and the address paragraph, on the %s page',
    (_locale, Page, row, rowClaims, intro, introClaims) => {
      render(<Page />)

      for (const claim of rowClaims)
        expect(screen.getByText(row)).toHaveTextContent(claim)
      for (const claim of introClaims)
        expect(screen.getByText(intro)).toHaveTextContent(claim)
    }
  )

  // ADR-073 decision 5: article-choice sharing is released, so the policy
  // describes what it sends, why, the default-off consent and what stays.
  it.each([
    [
      'English',
      PrivacyPolicyPage,
      /can also share an article you choose by hand/,
      [
        /improve automatic detection/,
        /off by default/,
        /asks you/,
        /Share my article choices/,
        /page address, cleaned the same way/,
        /selector/,
        /what automatic detection found/,
        /extension version/,
        /never send the page.s text or title/,
        /linked to your account/,
        /until you delete your account/,
        /stops future sends/,
      ],
      /A future version of the extension may offer/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      /扩展还可以分享你手动选择的正文/,
      [
        /改进自动识别/,
        /默认关闭/,
        /会先问你/,
        /「分享我的正文选择」（Share my article choices）/,
        /按同样规则清理的页面地址/,
        /选择器/,
        /自动识别的结果/,
        /扩展版本/,
        /从不发送页面的正文或标题/,
        /关联你的账号/,
        /注销账号/,
        /停止以后的发送/,
      ],
      /以后的扩展版本可能会提供/,
    ],
  ])(
    'describes article-choice sharing as released, on the %s page',
    (_locale, Page, passage, claims, futureClaim) => {
      const { container } = render(<Page />)

      const section = screen.getByText(passage)
      for (const claim of claims) expect(section).toHaveTextContent(claim)
      expect(container).not.toHaveTextContent(futureClaim)
    }
  )

  // ADR-076 Decision 3: written feedback, the editable cleaned URL and the
  // context fields, in each of the three passages that describe feedback.
  it.each([
    [
      'en',
      {
        intro: /never sent or stored either/,
        row: /^Feedback you send us/,
        section: /You can also write to us/,
        websiteLabel:
          /[“"]Write to the account team[”"] in the (website )?account menu/,
        extensionLabel: /[“"]Send feedback[”"] in the extension popup/,
      },
      /edit or clear it|edit it or clear it/,
      [
        /app version/,
        /browser.s name and major version/,
        /learning mode/,
        /site adapter/,
        /picked the article yourself|picked by you/,
      ],
      /never send the page.s text, its title or a screenshot/,
    ],
    [
      'zh',
      {
        intro: /页面的网址和标题也从不发送/,
        row: /^你发给我们的反馈/,
        section: /你也可以.*给我们写信/,
        websiteLabel:
          /账号菜单里(?:用|点)「发送反馈」（Write to the account team）/,
        extensionLabel: /扩展弹窗里(?:用|点)「发送反馈」（Send feedback）/,
      },
      /修改或清空/,
      [
        /应用版本/,
        /浏览器名称和主版本号/,
        /学习模式/,
        /站点适配器/,
        /自动识别还是你自己选的/,
      ],
      /从不发送页面的正文、标题或截图/,
    ],
  ] as const)(
    'discloses written feedback and what it carries, on the %s page',
    async (locale, passages, editableAddress, contextClaims, notSent) => {
      const { main } = await renderRoute('privacy', locale)
      const policy = within(main)
      const intro = policy.getByText(passages.intro)
      const row = policy.getByText(passages.row)
      const section = policy.getByText(passages.section)

      for (const passage of [intro, row, section]) {
        expect(passage).toHaveTextContent(passages.websiteLabel)
        expect(passage).toHaveTextContent(passages.extensionLabel)
      }
      expect(intro).toHaveTextContent(editableAddress)
      for (const claim of contextClaims) expect(row).toHaveTextContent(claim)
      for (const claim of [editableAddress, ...contextClaims, notSent]) {
        expect(section).toHaveTextContent(claim)
      }
    }
  )

  it('names the AI provider and where it runs, not "a third party"', () => {
    render(<PrivacyPolicyPage />)

    expect(
      screen.getAllByText(new RegExp(AI_PROVIDER.name)).length
    ).toBeGreaterThan(0)
    expect(
      screen.getAllByText(new RegExp(escapeRegExp(LEGAL.hostingRegion))).length
    ).toBeGreaterThan(0)
  })

  it('lists every sub-processor from the single source of truth', () => {
    render(<PrivacyPolicyPage />)

    for (const p of SUBPROCESSORS) {
      expect(
        screen.getAllByText(new RegExp(escapeRegExp(p.name))).length
      ).toBeGreaterThan(0)
    }
  })

  // The welcome and feedback emails go through Resend (#1627), which
  // receives the user's email address.
  it('lists Resend as the transactional email sub-processor, and the China list does not', () => {
    render(<PrivacyPolicyPage />)

    const resend = screen.getByRole('link', { name: 'Resend' })
    expect(resend).toHaveAttribute(
      'href',
      'https://resend.com/legal/privacy-policy'
    )
    const row = resend.closest('tr')!
    expect(row).toHaveTextContent('Transactional email')
    expect(row).toHaveTextContent(
      'Email address and the content of the email we send you'
    )
    expect(row).toHaveTextContent('United States')
    expect(CN_LEGAL.subprocessors.map((p) => p.name)).not.toContain('Resend')
  })

  it('states the "no URL, no title, no timestamp" boundary the code actually enforces', () => {
    render(<PrivacyPolicyPage />)

    expect(
      screen.getByText(/The address \(URL\) of any page you read/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/The domain or title of any page you read/)
    ).toBeInTheDocument()
  })

  // ADR-059: lookup events carry a timestamp, the one record finer than a
  // calendar day. The policy promises a ceiling (100 days), not the
  // configured retention, and must not still claim "nothing finer".
  it('discloses lookup events and their 100-day ceiling', () => {
    render(<PrivacyPolicyPage />)

    expect(
      screen.getByText(/the time and time zone of each word lookup/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /At most 100 days, then deleted automatically; only the daily lookup counts remain/
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/nothing finer/)).toBeNull()
  })

  it('says a person runs this, not a company', () => {
    render(<PrivacyPolicyPage />)

    expect(
      screen.getByText(/There is no company and no team/)
    ).toBeInTheDocument()
    // These pages were written for a company first. A leftover corporate
    // identity for the OPERATOR would mean the change was half-applied --
    // third-party names like "Amazon Web Services, Inc." are fine and are
    // deliberately not matched here.
    expect(screen.queryByText(/有限公司|Xingyue/)).toBeNull()
  })

  it('tells the reader how to delete their data, and where to write', () => {
    render(<PrivacyPolicyPage />)

    expect(screen.getByText(/Delete your data\./)).toBeInTheDocument()
    expect(
      screen.getAllByText(new RegExp(LEGAL.privacyEmail)).length
    ).toBeGreaterThan(0)
  })

  // ADR-032 Decision 8: "Save this link" keeps the page's address and title
  // on our server (saved_pages). Without this the policy contradicts both the
  // code and the Web Store's "Web history" disclosure.
  it('discloses that a page you save keeps its address and title until you delete it', () => {
    render(<PrivacyPolicyPage />)

    expect(
      screen.getByText(/The address and title of each page you save/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/The one exception/)).not.toBeInTheDocument()
  })
})

describe('Terms of Service', () => {
  it('warns that AI output can be confidently wrong', () => {
    render(<TermsPage />)

    expect(
      screen.getByText(/frequently useful and sometimes wrong/)
    ).toBeInTheDocument()
  })

  it('says subscriptions auto-renew', () => {
    render(<TermsPage />)

    expect(screen.getByText(/renew automatically/)).toBeInTheDocument()
  })

  // ADR-032 Decision 8: we keep a link, not the article, so a saved page
  // only reopens while the original site still serves it.
  it('says a saved page is only a link that depends on the original site', () => {
    render(<TermsPage />)
    expect(
      screen.getByText(/A page you save is kept as a link/)
    ).toBeInTheDocument()
  })
})

describe('Refund Policy', () => {
  it('states the no-questions window using the configured number of days', () => {
    render(<RefundPolicyPage />)

    expect(
      screen.getByText(new RegExp(`${LEGAL.subscriptionRefundDays} days`))
    ).toBeInTheDocument()
  })

  it('distinguishes unused credits (refundable) from consumed ones (not)', () => {
    render(<RefundPolicyPage />)

    expect(
      screen.getByText(/Unused credits can be refunded at any time/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Credits you have already spent are not refundable\./)
    ).toBeInTheDocument()
  })

  // ADR-049 Decision 8: refunding a subscription charge cancels the
  // subscription, so downtime is made up in credits, not money.
  it('makes up for downtime in credits, and says a refund ends the subscription', () => {
    render(<RefundPolicyPage />)

    expect(
      screen.getByText(/we will add credits to your account to make up for it/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Refunding a subscription charge also ends that subscription/
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/we will refund that\s+part/)).toBeNull()
  })

  // Credits wrongly deducted by a fault of ours are given back as
  // compensation, like downtime. ADR-094: a failed AI call that reached the
  // model is billed, so a charged failed request is not listed as our fault.
  it.each([
    [
      'English',
      RefundPolicyPage,
      /wrongly deducted/,
      `If credits are wrongly deducted because of a problem on ${SITE.name}’s side — a bug or a duplicate call, for example — we will give you the credits back as compensation, the same way we make up for downtime. That is not a refund question; just tell us.`,
    ],
    [
      'Chinese route',
      RefundPolicyZhPage,
      /误扣了积分/,
      `如果因为 ${SITE.name} 系统的问题（程序缺陷、重复调用等）误扣了积分，我们会补发积分作为补偿，和长时间停机一样。那不是退款问题，告诉我们就行。`,
    ],
  ])(
    'compensates wrongly deducted credits with credits, on the %s page',
    (_locale, Page, passage, text) => {
      render(<Page />)

      expect(screen.getByText(passage)).toHaveTextContent(text)
    }
  )

  it('does not claim to override local consumer law', () => {
    render(<RefundPolicyPage />)

    expect(
      screen.getByText(
        /Where your local law gives you more than this page does/
      )
    ).toBeInTheDocument()
  })
})

describe('site footer', () => {
  it('links to the English legal pages on an English-default deployment', () => {
    renderWithIntl(<SiteFooter />)

    expect(
      screen.getByRole('link', { name: 'Privacy Policy' })
    ).toHaveAttribute('href', '/privacy')
    expect(
      screen.getByRole('link', { name: 'Terms of Service' })
    ).toHaveAttribute('href', '/terms')
    expect(screen.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/refund'
    )
    expect(screen.getByRole('link', { name: 'Data sources' })).toHaveAttribute(
      'href',
      '/data-sources'
    )
    expect(
      screen.queryByRole('link', { name: '中文条款' })
    ).not.toBeInTheDocument()
  })

  // ADR-096: on a /zh page the footer is Chinese and its legal links stay in
  // Chinese; pages that are not localised keep their one URL.
  it('is Chinese on a Chinese page, with the legal links in Chinese', () => {
    renderWithIntl(<SiteFooter />, 'zh')

    expect(screen.getByRole('link', { name: '隐私政策' })).toHaveAttribute(
      'href',
      '/zh/privacy'
    )
    expect(screen.getByRole('link', { name: '用户协议' })).toHaveAttribute(
      'href',
      '/zh/terms'
    )
    expect(screen.getByRole('link', { name: '退款政策' })).toHaveAttribute(
      'href',
      '/zh/refund'
    )
    expect(screen.getByRole('link', { name: '数据来源' })).toHaveAttribute(
      'href',
      '/zh/data-sources'
    )
    expect(
      screen.queryByRole('link', { name: 'English terms' })
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '价格' })).toHaveAttribute(
      'href',
      '/zh/pricing'
    )
  })
})

// ADR-106 Decision 4: with a Chinese default the Chinese pages are unprefixed
// and every link to an English page goes under /en.
describe('with a Chinese-default deployment', () => {
  beforeEach(() => setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' }))
  afterEach(() => setRuntimeEnv({}))

  it('links the Chinese footer to unprefixed legal pages', () => {
    renderWithIntl(<SiteFooter />, 'zh')

    expect(screen.getByRole('link', { name: '隐私政策' })).toHaveAttribute(
      'href',
      '/privacy'
    )
    expect(screen.getByRole('link', { name: '数据来源' })).toHaveAttribute(
      'href',
      '/data-sources'
    )
    expect(screen.getByRole('link', { name: '价格' })).toHaveAttribute(
      'href',
      '/pricing'
    )
    expect(screen.getByRole('link', { name: '用户协议' })).toHaveAttribute(
      'href',
      '/terms'
    )
    expect(
      screen.queryByRole('link', { name: 'English terms' })
    ).not.toBeInTheDocument()
  })

  it('links the English footer to legal pages under /en', () => {
    renderWithIntl(<SiteFooter />)

    expect(
      screen.getByRole('link', { name: 'Privacy Policy' })
    ).toHaveAttribute('href', '/en/privacy')
    expect(
      screen.getByRole('link', { name: 'Terms of Service' })
    ).toHaveAttribute('href', '/en/terms')
    expect(
      screen.queryByRole('link', { name: '中文条款' })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['privacy', PrivacyPolicyPage, PrivacyPolicyZhPage],
    ['terms', TermsPage, TermsZhPage],
    ['refund', RefundPolicyPage, RefundPolicyZhPage],
    ['data-sources', DataSourcesPage, DataSourcesZhPage],
  ])('%s keeps its document links in the current language', (_name, En, Zh) => {
    const en = render(<En />)
    const enHrefs = Array.from(en.container.querySelectorAll('main a'))
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => href.startsWith('/'))
    expect(enHrefs.filter((href) => !href.startsWith('/en/'))).toEqual([])
    en.unmount()

    const zh = render(<Zh />)
    const zhHrefs = Array.from(zh.container.querySelectorAll('main a'))
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => href.startsWith('/'))
    expect(zhHrefs.filter((href) => href.startsWith('/en/'))).toEqual([])
  })
})

describe('launch blockers', () => {
  // A TODO shipped into a published policy is worse than a missing page: it
  // names no entity while looking like it does. Every placeholder in
  // lib/legal.ts must stay filled.
  it('has no unfilled placeholders left in lib/legal.ts', () => {
    const unfilled = Object.entries(LEGAL)
      .filter(([, v]) => typeof v === 'string' && v.startsWith('TODO'))
      .map(([k]) => k)

    expect(unfilled).toEqual([])
  })
})

// --- the Chinese versions (LAUNCH-CHECKLIST §6.2b) -------------------------
//
// Two hand-written translations drift. These tests do not check the wording
// -- no test can -- but they do catch the failure that actually happens:
// someone edits one language and forgets the other, and the two pages stop
// saying the same number of things.

describe('bilingual legal pages', () => {
  const pairs: [string, () => React.JSX.Element, () => React.JSX.Element][] = [
    ['privacy', PrivacyPolicyPage, PrivacyPolicyZhPage],
    ['terms', TermsPage, TermsZhPage],
    ['refund', RefundPolicyPage, RefundPolicyZhPage],
    ['data-sources', DataSourcesPage, DataSourcesZhPage],
  ]

  it.each(pairs)(
    '%s has the same section count in both languages',
    (_n, En, Zh) => {
      const en = render(<En />)
      const enCount = en.container.querySelectorAll('h2').length
      en.unmount()

      const zh = render(<Zh />)
      const zhCount = zh.container.querySelectorAll('h2').length

      expect(zhCount).toBe(enCount)
    }
  )

  describe.each(['privacy', 'terms', 'refund', 'data-sources'] as const)(
    '%s route',
    (name) => {
      it.each([
        ['en', 'Read this page in Chinese'],
        ['zh', '用英文阅读本页'],
      ] as const)(
        'omits the title language switch in %s',
        async (locale, switchLabel) => {
          const { main } = await renderRoute(name, locale)
          expect(
            within(main).queryByRole('link', { name: switchLabel })
          ).not.toBeInTheDocument()
        }
      )
    }
  )

  it.each([
    [
      'English',
      DataSourcesPage,
      /dictionary text/,
      /each recording/,
      /author/,
      /source/,
      /license/,
      /player/,
      /Wikimedia privacy policy/,
      /reuse guidance/,
    ],
    [
      'Chinese',
      DataSourcesZhPage,
      /词典文本/,
      /每段录音/,
      /作者/,
      /来源/,
      /许可证/,
      /播放器/,
      /Wikimedia 隐私政策/,
      /复用指南/,
    ],
  ] as const)(
    'credits Commons pronunciation recordings on the %s data-sources page',
    (
      _locale,
      Page,
      dictionary,
      recording,
      author,
      source,
      license,
      player,
      privacy,
      reuse
    ) => {
      render(<Page />)
      const section = sectionOf(screen.getByRole('main'), /Wikimedia Commons/)
      for (const claim of [
        dictionary,
        recording,
        author,
        source,
        license,
        player,
      ]) {
        expect(section).toHaveTextContent(claim)
      }
      expect(
        within(section).getByRole('link', { name: privacy })
      ).toHaveAttribute(
        'href',
        'https://foundation.wikimedia.org/wiki/Policy:Privacy_policy'
      )
      expect(
        within(section).getByRole('link', { name: reuse })
      ).toHaveAttribute(
        'href',
        'https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia'
      )
    }
  )

  // ADR-132: Wiktionary CC BY-SA 4.0 attribution on /data-sources.
  it.each([
    [
      'English',
      DataSourcesPage,
      'https://creativecommons.org/licenses/by-sa/4.0/',
      /modified/i,
    ],
    [
      'Chinese',
      DataSourcesZhPage,
      'https://creativecommons.org/licenses/by-sa/4.0/deed.zh',
      /修改/,
    ],
  ])(
    'credits Wiktionary under CC BY-SA 4.0 on the %s data-sources page',
    (_locale, Page, licenceHref, modified) => {
      render(<Page />)

      expect(
        screen.getByRole('heading', { name: 'English Wiktionary' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('link', {
          name: /Creative Commons Attribution-ShareAlike 4.0 International|知识共享署名-相同方式共享 4.0/,
        })
      ).toHaveAttribute('href', licenceHref)
      expect(screen.getByText(/CC BY-SA 4.0/)).toBeInTheDocument()
      expect(screen.getByText(modified)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Wiktextract' })).toHaveAttribute(
        'href',
        'https://github.com/tatuylonen/wiktextract'
      )
      expect(screen.getByRole('link', { name: 'kaikki.org' })).toHaveAttribute(
        'href',
        'https://kaikki.org/'
      )
    }
  )

  it.each([
    ['terms', TermsPage, 'Data sources', '/data-sources'],
    ['terms zh', TermsZhPage, '数据来源', '/zh/data-sources'],
    ['privacy', PrivacyPolicyPage, 'Data sources', '/data-sources'],
    ['privacy zh', PrivacyPolicyZhPage, '数据来源', '/zh/data-sources'],
  ])('%s links to the data-sources page', (_name, Page, linkName, href) => {
    const { container } = render(<Page />)
    const main = container.querySelector('main')
    expect(main).not.toBeNull()
    const link = Array.from(main!.querySelectorAll('a')).find(
      (a) => a.textContent?.trim() === linkName
    )
    expect(link).toHaveAttribute('href', href)
  })

  it('says which language governs, so a drifted translation is still resolvable', () => {
    render(<TermsZhPage />)
    expect(screen.getByText(/以中文版为准/)).toBeInTheDocument()
  })

  it('marks the Chinese pages as Chinese for screen readers and search engines', () => {
    const { container } = render(<PrivacyPolicyZhPage />)
    expect(container.querySelector('main')).toHaveAttribute('lang', 'zh-Hans')
  })

  it('discloses saved pages in the Chinese privacy policy too', () => {
    render(<PrivacyPolicyZhPage />)

    expect(screen.getByText(/你保存的每个页面的网址和标题/)).toBeInTheDocument()
    expect(screen.queryByText(/唯一的例外/)).not.toBeInTheDocument()
  })

  it('discloses lookup events in the Chinese privacy policy too', () => {
    render(<PrivacyPolicyZhPage />)

    expect(screen.getByText(/每次查词的时间和时区/)).toBeInTheDocument()
    expect(
      screen.getByText(/最多保留 100 天，之后自动删除，只保留按天的查词次数/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/没有更细的/)).toBeNull()
  })

  // ADR-062 Decision 9: what deleting an account removes, what it keeps
  // (the ledger, Stripe's records, the email HMAC) and why.
  it('explains what account deletion removes and keeps, in both languages', () => {
    const en = render(<PrivacyPolicyPage />)
    expect(
      screen.getByRole('heading', { name: 'Deleting your account' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /delete your account at any time on the Account Preferences page/
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(/A keyed hash \(HMAC\) of your email address/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/credit ledger and your subscription records/)
    ).toBeInTheDocument()
    en.unmount()

    render(<PrivacyPolicyZhPage />)
    expect(
      screen.getByRole('heading', { name: '注销账号' })
    ).toBeInTheDocument()
    expect(screen.getByText(/邮箱地址的带密钥哈希（HMAC）/)).toBeInTheDocument()
    expect(screen.getByText(/积分账本和订阅记录/)).toBeInTheDocument()
  })

  // ADR-049 Decision 14: the operator can look at account and billing data.
  it('says the operator may view account and billing data, in both languages', () => {
    const en = render(<PrivacyPolicyPage />)
    expect(
      screen.getByText(
        /may view your account and billing data for customer support and accounting/
      )
    ).toBeInTheDocument()
    en.unmount()

    render(<PrivacyPolicyZhPage />)
    expect(
      screen.getByText(/为客服和账务目的，可以查看你的账号与账单数据/)
    ).toBeInTheDocument()
  })

  it('makes up for downtime in credits in the Chinese refund policy and terms too', () => {
    const refund = render(<RefundPolicyZhPage />)
    expect(screen.getByText(/我们会给你的账户补发积分/)).toBeInTheDocument()
    expect(
      screen.getByText(/订阅扣款一经退款，该订阅随即结束/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/我们会退还这一部分/)).toBeNull()
    refund.unmount()

    const en = render(<TermsPage />)
    expect(
      screen.getByText(/Extended paid downtime is made up in credits/)
    ).toBeInTheDocument()
    en.unmount()

    render(<TermsZhPage />)
    expect(
      screen.getByText(/付费期间的长时间停机以补发积分的方式补偿/)
    ).toBeInTheDocument()
  })

  it('says a saved page is only a link in the Chinese terms too', () => {
    render(<TermsZhPage />)
    expect(screen.getByText(/你保存的页面只是一个链接/)).toBeInTheDocument()
  })

  it('keeps the "no company" framing in Chinese too', () => {
    render(<TermsZhPage />)
    expect(screen.getByText(/不是一家公司/)).toBeInTheDocument()
  })

  it('carries the limitation of liability as its own signposted section', () => {
    // 《民法典》496: the party supplying standard terms must draw attention
    // to the ones limiting its own liability. A clause buried mid-paragraph
    // is the thing that rule exists to catch.
    render(<TermsZhPage />)
    expect(
      screen.getByRole('heading', { name: /责任限制/ })
    ).toBeInTheDocument()
  })
})

// --- the China edition (#1425, ADR-035, ADR-036, ADR-104, ADR-114) ----------
//
// The same route components, selected by EDITION. These tests render the
// production routes and read the legal document (`main`), so the footer alone
// cannot satisfy them.

type LegalName = 'privacy' | 'terms' | 'refund'
type PageLocale = 'zh' | 'en'

const legalRoutes = {
  privacy: privacyRoute,
  terms: termsRoute,
  refund: refundRoute,
  'data-sources': dataSourcesRoute,
}

const cnPages: [LegalName, PageLocale][] = [
  ['privacy', 'zh'],
  ['privacy', 'en'],
  ['terms', 'zh'],
  ['terms', 'en'],
  ['refund', 'zh'],
  ['refund', 'en'],
]

async function renderRoute(name: keyof typeof legalRoutes, locale: PageLocale) {
  const element = await legalRoutes[name].default({
    params: Promise.resolve({ locale }),
  } as never)
  const view = renderWithIntl(element, locale)
  const main = view.container.querySelector('main') as HTMLElement
  return { ...view, main }
}

function sectionOf(main: HTMLElement, heading: RegExp): HTMLElement {
  const h2 = Array.from(main.querySelectorAll('h2')).find((h) =>
    heading.test(h.textContent ?? '')
  )
  expect(h2).toBeDefined()
  return h2!.closest('section') as HTMLElement
}

describe.each(['global', 'cn'] as const)(
  '%s Privacy destination references',
  (edition) => {
    beforeEach(() => setRuntimeEnv({ EDITION: edition }))
    afterEach(() => setRuntimeEnv({}))

    it.each([
      {
        locale: 'en',
        savedPages:
          /change a saved link’s title or delete it on the Saved Links page of .+?, and it is kept until you delete it \(or your account is deleted\)/,
        rights:
          /Delete your account yourself on the Account Preferences page, or email/,
        deletion: {
          global:
            /on the Account Preferences page\. The deletion is immediate and permanent/,
          cn: /on the Account Preferences page by typing DELETE to confirm\. The deletion is immediate and permanent/,
        },
      },
      {
        locale: 'zh',
        savedPages:
          /的「收藏的链接」（Saved Links） 页面修改收藏链接的标题或删除它，在删除它（或注销账号）之前它会一直保留/,
        rights: /在「设置」（Account Preferences）页自己注销账号，或写信到/,
        deletion: {
          global:
            /在「设置」（Account Preferences）页注销账号。注销立即生效且无法撤销/,
          cn: /在「设置」（Account Preferences）页输入 DELETE 确认，注销账号。注销立即生效且无法撤销/,
        },
      },
    ] as const)(
      'resolves English destination labels in each $locale passage',
      async ({ locale, savedPages, rights, deletion }) => {
        const { main } = await renderRoute('privacy', locale)
        for (const passage of [savedPages, rights, deletion[edition]]) {
          expect(within(main).getByText(passage)).toBeInTheDocument()
        }
      }
    )
  }
)

describe('China edition legal pages', () => {
  const operator = CN_EDITION_PROFILE.operator
  const siteName = CN_EDITION_PROFILE.siteName

  beforeEach(() => {
    setRuntimeEnv({ EDITION: 'cn', UI_DEFAULT_LANGUAGE: 'zh' })
    process.env.EDITION = 'cn'
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
  })
  afterEach(() => {
    setRuntimeEnv({})
    delete process.env.EDITION
    delete process.env.UI_DEFAULT_LANGUAGE
  })

  it.each(cnPages)(
    '%s (%s) names the registered company, the filed site name and the cn contacts',
    async (name, locale) => {
      const { main } = await renderRoute(name, locale)

      expect(main).toHaveTextContent(operator)
      expect(main).toHaveTextContent(siteName)
      expect(main).not.toHaveTextContent(/Catglish|catglish\.com|YUE WANG/)
      expect(main).toHaveTextContent(
        name === 'privacy'
          ? CN_EDITION_PROFILE.privacyEmail
          : CN_EDITION_PROFILE.contactEmail
      )
      expect(main).not.toHaveTextContent(LEGAL.contactEmail)
    }
  )

  it.each(cnPages)(
    '%s (%s) leaves out the global edition providers, subscriptions and placeholders',
    async (name, locale) => {
      const { main } = await renderRoute(name, locale)

      expect(main).not.toHaveTextContent(
        /Clerk|Stripe|Sentry|OpenRouter|Cloudflare|Tokyo|东京|Amazon Web Services|subscription|订阅|中国境外|个人信息向境外提供|TODO|TBD|lorem/i
      )
      expect(main).not.toHaveTextContent(/\bAWS\b/)
      expect(main).not.toHaveTextContent(
        /by email|通过邮件|tell you by email|发送邮件通知/i
      )
    }
  )

  it.each(cnPages)(
    '%s (%s) shows the translation notice on the English page only',
    async (name, locale) => {
      const { main } = await renderRoute(name, locale)

      if (locale === 'en') {
        expect(main).toHaveTextContent(
          'This page is a translation of the Chinese version. If the two differ, the Chinese version governs.'
        )
      } else {
        expect(main).not.toHaveTextContent(/本页为|以中文版为准/)
      }
    }
  )

  it.each(cnPages)(
    '%s (%s) puts the filed site name in the metadata with canonical and alternates',
    async (name, locale) => {
      const metadata = await legalRoutes[name].generateMetadata({
        params: Promise.resolve({ locale }),
      } as never)

      expect(String(metadata.title)).toContain(siteName)
      expect(String(metadata.title)).not.toContain('Catglish')
      expect(String(metadata.description)).toContain(siteName)
      expect(String(metadata.description)).not.toContain('Catglish')
      expect(metadata.alternates).toEqual({
        canonical: locale === 'zh' ? `/${name}` : `/en/${name}`,
        languages: { en: `/en/${name}`, zh: `/${name}` },
      })
    }
  )

  it('has the same section count in both languages for each cn page', async () => {
    for (const name of ['privacy', 'terms', 'refund'] as const) {
      const en = await renderRoute(name, 'en')
      const enCount = en.main.querySelectorAll('h2').length
      en.unmount()
      const zh = await renderRoute(name, 'zh')
      expect(zh.main.querySelectorAll('h2').length).toBe(enCount)
      zh.unmount()
    }
  })

  describe('privacy policy', () => {
    const filing = 'Zhejiang-DeepSeek-2026-0001'

    it.each([
      ['en', 'Provider'],
      ['zh', '服务商'],
    ] as const)(
      'lists the four cn sub-processors in the disclosure table (%s)',
      async (locale, header) => {
        const { main } = await renderRoute('privacy', locale)
        const table = Array.from(main.querySelectorAll('table')).find((t) =>
          t.textContent?.startsWith(header)
        )

        expect(table).toBeDefined()
        expect(CN_LEGAL.subprocessors).toHaveLength(4)
        expect(
          Array.from(table!.querySelectorAll('tbody tr')).map(
            (row) => row.querySelector('a')?.textContent
          )
        ).toEqual(CN_LEGAL.subprocessors.map((p) => p.name))
        expect(table).toHaveTextContent(CN_EDITION_PROFILE.hosting.provider)
        expect(table).toHaveTextContent(CN_EDITION_PROFILE.hosting.region)
        expect(CN_LEGAL.ai.model).toBe('DeepSeek-V4.1-Flash')
        expect(table).toHaveTextContent(/Tencent \/ WeChat/)
        expect(table).toHaveTextContent(/Alipay/)
        expect(table).toHaveTextContent(/DeepSeek/)
      }
    )

    it('describes direct DeepSeek processing, sign-in, payments, hosting and PIPL rights in English', async () => {
      const { main } = await renderRoute('privacy', 'en')

      expect(main).toHaveTextContent(/sent directly to DeepSeek/)
      expect(main).toHaveTextContent(CN_LEGAL.ai.model)
      expect(main).toHaveTextContent(
        /Account, AI, top-up and refund features apply only where they are available/
      )
      expect(main).toHaveTextContent(
        /WeChat sign-in through our self-hosted Logto/
      )
      expect(main).toHaveTextContent(/WeChat unionid/)
      expect(main).toHaveTextContent(
        /WeChat sign-in gives us neither an email address nor a phone number/
      )
      expect(main).toHaveTextContent(/Alipay and WeChat Pay/)
      expect(main).toHaveTextContent(
        /Alibaba Cloud’s Hangzhou region \(cn-hangzhou\)/
      )
      expect(main).toHaveTextContent(/do not transfer it abroad/)
      expect(main).toHaveTextContent(/Personal Information Protection Law/)
      expect(main).toHaveTextContent(/PIPL/)
      expect(main).toHaveTextContent(/under 14/)
    })

    it('describes direct DeepSeek processing, sign-in, payments, hosting and PIPL rights in Chinese', async () => {
      const { main } = await renderRoute('privacy', 'zh')

      expect(main).toHaveTextContent(/直接发送给 DeepSeek/)
      expect(main).toHaveTextContent(CN_LEGAL.ai.model)
      expect(main).toHaveTextContent(
        /账号、AI、充值和退款功能仅在你所用的部署提供它们时适用/
      )
      expect(main).toHaveTextContent(/通过我们自建的 Logto 进行微信登录/)
      expect(main).toHaveTextContent(/微信 unionid/)
      expect(main).toHaveTextContent(/微信登录不会提供邮箱地址或手机号/)
      expect(main).toHaveTextContent(/支付宝和微信支付/)
      expect(main).toHaveTextContent(/阿里云杭州地域（cn-hangzhou）/)
      expect(main).toHaveTextContent(/不涉及跨境传输/)
      expect(main).toHaveTextContent(/《个人信息保护法》/)
      expect(main).toHaveTextContent(/14 岁以下/)
    })

    it('covers what account deletion removes, forfeits and keeps in English', async () => {
      const { main } = await renderRoute('privacy', 'en')
      const section = sectionOf(main, /Deleting your account/)

      expect(section).toHaveTextContent(
        /on the Account Preferences page by typing DELETE to confirm/
      )
      expect(section).toHaveTextContent(
        /credits left in the account are forfeited/
      )
      expect(section).toHaveTextContent(
        /ask for it under our Refund Policy before you delete the account/
      )
      expect(
        within(section).getByRole('link', { name: 'Refund Policy' })
      ).toHaveAttribute('href', '/en/refund')
      expect(section).toHaveTextContent(/credit ledger/)
      expect(section).toHaveTextContent(/top-up order records/)
      expect(section).toHaveTextContent(
        /keyed hash \(HMAC\) of your WeChat unionid/
      )
      expect(section).toHaveTextContent(
        /Signing up again with the same WeChat account does not give a second free trial or invite reward/
      )
    })

    it('covers what account deletion removes, forfeits and keeps in Chinese', async () => {
      const { main } = await renderRoute('privacy', 'zh')
      const section = sectionOf(main, /注销账号/)

      expect(section).toHaveTextContent(
        /在「设置」（Account Preferences）页输入 DELETE 确认/
      )
      expect(section).toHaveTextContent(/剩余的积分全部作废/)
      expect(section).toHaveTextContent(/请在注销之前按退款政策申请/)
      expect(
        within(section).getByRole('link', { name: '退款政策' })
      ).toHaveAttribute('href', '/refund')
      expect(section).toHaveTextContent(/积分账本/)
      expect(section).toHaveTextContent(/充值订单记录/)
      expect(section).toHaveTextContent(/微信 unionid 的带密钥哈希（HMAC）/)
      expect(section).toHaveTextContent(
        /用同一个微信账号重新注册不会再获得免费试用或邀请奖励/
      )
    })

    it('describes publication and the effective date of policy changes', async () => {
      const en = await renderRoute('privacy', 'en')
      expect(sectionOf(en.main, /Changes to this policy/)).toHaveTextContent(
        /publish the revised policy on this page, with its effective date/
      )
      en.unmount()

      const zh = await renderRoute('privacy', 'zh')
      expect(sectionOf(zh.main, /本政策的变更/)).toHaveTextContent(
        /在本页发布修订后的政策及其生效日期/
      )
    })

    it('uses the Edge settings label and the cn website domain', async () => {
      const en = await renderRoute('privacy', 'en')
      expect(sectionOf(en.main, /What the extension does/)).toHaveTextContent(
        /Microsoft Edge’s extension settings/
      )
      expect(sectionOf(en.main, /What we store/)).toHaveTextContent(
        /saved list on catglish\.net/
      )
      en.unmount()

      const zh = await renderRoute('privacy', 'zh')
      expect(
        sectionOf(zh.main, /扩展在你访问的网页上做了什么/)
      ).toHaveTextContent(/Microsoft Edge 的扩展设置/)
      expect(sectionOf(zh.main, /我们保存什么/)).toHaveTextContent(
        /你在 catglish\.net 上的收藏列表/
      )
    })

    it('shows the model filing number only when there is one', async () => {
      const without = await renderRoute('privacy', 'en')
      expect(without.main).not.toHaveTextContent(/filing number/i)
      without.unmount()
      const withoutZh = await renderRoute('privacy', 'zh')
      expect(withoutZh.main).not.toHaveTextContent(/备案号/)
      withoutZh.unmount()

      const replaced = jest.replaceProperty(CN_LEGAL.ai, 'filingNumber', filing)
      try {
        const en = await renderRoute('privacy', 'en')
        expect(en.main).toHaveTextContent(`Model filing number: ${filing}`)
        en.unmount()
        const zh = await renderRoute('privacy', 'zh')
        expect(zh.main).toHaveTextContent(`模型备案号：${filing}`)
      } finally {
        replaced.restore()
      }
    })
  })

  describe('terms', () => {
    it.each(['zh', 'en'] as const)(
      'numbers the headings 1 to 14 in display order (%s)',
      async (locale) => {
        const { main } = await renderRoute('terms', locale)
        const headings = Array.from(main.querySelectorAll('h2')).map(
          (h) => h.textContent ?? ''
        )

        expect(headings).toHaveLength(14)
        headings.forEach((heading, i) =>
          expect(heading.startsWith(`${i + 1}. `)).toBe(true)
        )
      }
    )

    it('keeps the global headings 1 to 15 with EDITION unset', async () => {
      setRuntimeEnv({})
      delete process.env.EDITION
      const { main } = await renderRoute('terms', 'en')

      expect(main.querySelectorAll('h2')).toHaveLength(15)
      expect(main).toHaveTextContent(/4\. Subscriptions/)
    })

    it('describes top-ups, deletion, mainland law and no designated forum in English', async () => {
      const { main } = await renderRoute('terms', 'en')

      expect(sectionOf(main, /Credits/)).toHaveTextContent(/top-ups/)
      expect(sectionOf(main, /Ending the agreement/)).toHaveTextContent(
        /delete your account yourself on the Settings page/
      )
      const law = sectionOf(main, /Governing law/)
      expect(law).toHaveTextContent(
        /laws of mainland China \(the People.s Republic of China\)/
      )
      expect(law).toHaveTextContent(/mandatory consumer protections/)
      expect(main).not.toHaveTextContent(/court|venue|arbitrat/i)
    })

    it('describes top-ups, deletion, mainland law and no designated forum in Chinese', async () => {
      const { main } = await renderRoute('terms', 'zh')

      expect(sectionOf(main, /积分/)).toHaveTextContent(/充值/)
      expect(sectionOf(main, /协议的终止/)).toHaveTextContent(
        /在设置页自行注销账号/
      )
      const law = sectionOf(main, /适用法律/)
      expect(law).toHaveTextContent(/中华人民共和国大陆法律/)
      expect(law).toHaveTextContent(/强制性消费者保护规定/)
      expect(main).not.toHaveTextContent(/法院|仲裁|管辖权/)
    })

    it.each([
      ['en', /Refund Policy/, '/en/refund'],
      ['zh', /退款政策/, '/refund'],
    ] as const)(
      'links to the same-language refund policy (%s)',
      async (locale, name, href) => {
        const { main } = await renderRoute('terms', locale)
        const links = within(main).getAllByRole('link', { name })

        expect(links.length).toBeGreaterThan(0)
        for (const link of links) expect(link).toHaveAttribute('href', href)
      }
    )

    it.each([
      [
        'en',
        /Refunds/,
        /Ending the agreement/,
        [
          /generally not refundable/,
          /can be refunded in full if you ask within 7 × 24 hours of successful payment and your account’s top-up credit pool has had no spending deducted from the moment the payment succeeded until an administrator handles your request/,
          /duplicate charge, an incorrect charge amount or a service failure[^.]*can be refunded in full, as an administrator determines, whatever the time elapsed or the credits spent/,
          /stops the service/,
        ],
        /request a refund of your unused paid top-up credits/,
      ],
      [
        'zh',
        /退款/,
        /协议的终止/,
        [
          /一般不予退款/,
          /成功支付后 7 × 24 小时内申请，且从付款成功起到管理员处理申请为止，你账户的充值积分池没有发生过任何消费扣减的，可全额退款/,
          /重复扣款、扣款金额错误或服务故障[^。]*经管理员判定可全额退款，不受时间和消耗限制/,
          /停止服务/,
        ],
        /申请退还未使用的已付费充值积分/,
      ],
    ] as const)(
      'summarises the three refund exceptions and the shutdown rule (%s)',
      async (locale, refundHeading, endingHeading, claims, shutdown) => {
        const { main } = await renderRoute('terms', locale)
        const refunds = sectionOf(main, refundHeading)

        for (const claim of claims) expect(refunds).toHaveTextContent(claim)
        expect(sectionOf(main, endingHeading)).toHaveTextContent(shutdown)
      }
    )

    it.each([
      [
        'en',
        /Availability/,
        /see the Refund Policy/,
        /made up in credits|compensat/i,
      ],
      ['zh', /可用性/, /见退款政策/, /补发积分|补偿/],
    ] as const)(
      'refers service-failure loss to the refund policy without a separate promise (%s)',
      async (locale, heading, referral, promise) => {
        const { main } = await renderRoute('terms', locale)
        const availability = sectionOf(main, heading)

        expect(availability).toHaveTextContent(referral)
        expect(availability).not.toHaveTextContent(promise)
      }
    )

    it.each([
      ['en', /The service/, /Changes/, /Refund Policy/, /refund/i],
      ['zh', /服务内容/, /变更/, /退款政策/, /退款|退还/],
    ] as const)(
      'makes no separate refund promise for feature changes or new terms (%s)',
      async (locale, service, changes, policy, anyRefund) => {
        const { main } = await renderRoute('terms', locale)

        expect(sectionOf(main, service)).toHaveTextContent(policy)
        expect(sectionOf(main, changes)).not.toHaveTextContent(anyRefund)
        expect(main).not.toHaveTextContent(
          /refund the unused portion|退还.*未使用的部分/
        )
      }
    )

    it.each([
      ['en', /Ending the agreement/, /Changes/, /rights you have by law/],
      ['zh', /协议的终止/, /变更/, /你依法享有的权利/],
    ] as const)(
      'preserves statutory rights in ending and changes (%s)',
      async (locale, ending, changes, statutory) => {
        const { main } = await renderRoute('terms', locale)

        expect(sectionOf(main, ending)).toHaveTextContent(statutory)
        expect(sectionOf(main, changes)).toHaveTextContent(statutory)
      }
    )
  })

  describe('refund policy', () => {
    it.each([
      [
        'en',
        /Credits/,
        [
          /Top-up credits are generally not refundable/,
          /qualifies for a full refund if you ask within 7 × 24 hours of successful payment and nothing is deducted from your account’s top-up pool from that payment until an administrator handles your request/,
          /credit grants, later purchases and refund clawbacks are not spending/,
          /reverse the credits that order granted/,
          /qualifies for a full refund of the order, as an administrator determines, whatever the time elapsed or the credits spent/,
          /duplicate charge, an incorrect charge amount or a service failure/,
          /even if your balance becomes negative/,
          /compensate you with credits/,
          /announce it in advance/,
          /request a refund of your unused paid top-up credits/,
          /lesser of your top-up pool balance and the total credits issued by your paid top-up orders/,
          /from your newest order to your oldest/,
          /capped at each order’s original grant/,
          /actual price you paid per credit/,
          /through that order’s original payment channel/,
          /the only case in which an order is refunded in part/,
        ],
      ],
      [
        'zh',
        /积分/,
        [
          /充值积分一般不予退款/,
          /成功支付后 7 × 24 小时内申请，且从该笔支付起直到管理员处理你的申请，你账户的充值积分池没有发生过消耗扣减，该订单可全额退款/,
          /赠送、后续购买和退款扣回不算消耗/,
          /冲回该订单发放的积分/,
          /重复扣款、扣款金额错误或服务故障导致你无法正常使用积分的，经管理员判定可全额退还该订单，不受时间和消耗限制/,
          /即使余额因此变为负数/,
          /以积分补偿/,
          /提前公告/,
          /申请退还未使用的已付费充值积分/,
          /充值积分池余额与你的已付费充值订单累计发放积分两者中的较小值/,
          /从最新订单到最早订单/,
          /不超过每笔订单的原始发放量/,
          /实际支付的每积分单价/,
          /该订单的原支付渠道/,
          /这是唯一的部分退款情形/,
        ],
      ],
    ] as const)(
      'states the top-up refund rules (%s)',
      async (locale, heading, claims) => {
        const { main } = await renderRoute('refund', locale)
        const credits = sectionOf(main, heading)

        for (const claim of claims) expect(credits).toHaveTextContent(claim)
      }
    )

    it.each([
      [
        'en',
        /How to ask/,
        [
          /When refund requests are available in the feedback system for your account/,
          /If they are not available, email support@/,
          /refund_request/,
          /order number and the reason/,
          /An administrator handles the request/,
          /original payment channel of each affected order/,
        ],
        /Disputes/,
        [
          /Alipay’s complaint process/,
          /WeChat Pay’s complaint process/,
          /the platform forwards your complaint to us, as the merchant, to handle/,
        ],
        /Abuse/,
        /topping up/,
        /Where your local law gives you more than this page does/,
      ],
      [
        'zh',
        /怎么申请/,
        [
          /反馈系统对你的账号提供退款申请时/,
          /未提供时，请写信到/,
          /refund_request/,
          /订单号和理由/,
          /由管理员处理/,
          /每笔受影响订单的原支付渠道/,
        ],
        /争议/,
        [
          /支付宝的投诉流程/,
          /微信支付的投诉流程/,
          /平台都会转交给我们（商户）处理/,
        ],
        /滥用/,
        /反复充值/,
        /你所在地的法律给你的保护高于本页时/,
      ],
    ] as const)(
      'explains how to ask, who handles it, disputes and abuse (%s)',
      async (
        locale,
        askHeading,
        askClaims,
        disputeHeading,
        disputeClaims,
        abuseHeading,
        abuseClaim,
        localLaw
      ) => {
        const { main } = await renderRoute('refund', locale)
        const ask = sectionOf(main, askHeading)
        const disputes = sectionOf(main, disputeHeading)

        for (const claim of askClaims) expect(ask).toHaveTextContent(claim)
        for (const claim of disputeClaims)
          expect(disputes).toHaveTextContent(claim)
        expect(sectionOf(main, abuseHeading)).toHaveTextContent(abuseClaim)
        expect(main).toHaveTextContent(localLaw)
      }
    )
  })
})

// --- error reports to Sentry in the global edition (ADR-117 Decision 3, 5) ---

describe('global edition privacy policy: error reports', () => {
  beforeEach(() => {
    setRuntimeEnv({})
    delete process.env.EDITION
  })

  const words = {
    en: {
      stored: /What we store/,
      providers: /Who else receives your data/,
      extension: /What the extension does/,
      purpose: 'Error reporting',
      reports: /error report/i,
      cleaned: /origin and path only/i,
      sent: /error type and stack-trace positions/i,
      oldMessage: /error message and stack trace/,
      excluded: [
        /error message text/,
        /page’s text/,
        /its title/,
        /text you select/,
        /words or sentences you look up/,
        /screenshots/,
        /your email address/,
        /your IP address/,
      ],
      forbidden: /performance|\/api\/|request URLs/i,
      neverSent: /never sent or stored either/,
      readOnly: /Pages you only read/,
      extensionWord: /extension/,
    },
    zh: {
      stored: /我们保存什么/,
      providers: /还有谁会收到你的数据/,
      extension: /扩展在你访问的网页上做了什么/,
      purpose: '错误报告',
      reports: /错误报告/,
      cleaned: /只保留来源和路径/,
      sent: /错误类型和调用栈位置/,
      oldMessage: /错误信息和调用栈/,
      excluded: [
        /错误信息文字/,
        /页面的正文/,
        /页面的标题/,
        /你划选的文字/,
        /你查询的单词或句子/,
        /截图/,
        /你的邮箱/,
        /你的 IP 地址/,
      ],
      forbidden: /性能|\/api\/|请求地址/,
      neverSent: /也从不发送、从不保存/,
      readOnly: /你只是读过/,
      extensionWord: /扩展/,
    },
  }

  const rowWith = (section: HTMLElement, text: RegExp): HTMLElement => {
    const row = Array.from(section.querySelectorAll('tr')).find((r) =>
      text.test(r.textContent ?? '')
    )
    expect(row).toBeDefined()
    return row as HTMLElement
  }

  const expectReportDisclosure = (
    row: HTMLElement,
    w: (typeof words)[keyof typeof words]
  ) => {
    expect(row).toHaveTextContent(w.cleaned)
    for (const excluded of w.excluded) expect(row).toHaveTextContent(excluded)
    expect(row).toHaveTextContent(w.sent)
    expect(row).not.toHaveTextContent(w.oldMessage)
    expect(row).not.toHaveTextContent(w.forbidden)
  }

  const paragraphWith = (main: HTMLElement, text: RegExp): HTMLElement => {
    const p = Array.from(main.querySelectorAll('p')).find((e) =>
      text.test(e.textContent ?? '')
    )
    expect(p).toBeDefined()
    return p as HTMLElement
  }

  it.each(['en', 'zh'] as const)(
    'describes the Sentry sub-processor entry as error reporting (%s)',
    async (locale) => {
      const w = words[locale]
      const { main } = await renderRoute('privacy', locale)
      const row = rowWith(sectionOf(main, w.providers), /Sentry/)

      expect(row).toHaveTextContent(w.purpose)
      expectReportDisclosure(row, w)
    }
  )

  it.each(['en', 'zh'] as const)(
    'describes the error report data row for the website and the extension (%s)',
    async (locale) => {
      const w = words[locale]
      const { main } = await renderRoute('privacy', locale)
      const row = rowWith(sectionOf(main, w.stored), w.reports)

      expectReportDisclosure(row, w)
      expect(row).toHaveTextContent(w.extensionWord)
    }
  )

  it.each(['en', 'zh'] as const)(
    'lets the three passages about what leaves the browser allow for error reports (%s)',
    async (locale) => {
      const w = words[locale]
      const { main } = await renderRoute('privacy', locale)

      const list = sectionOf(main, w.extension).querySelector('ul')
      expect(list).toHaveTextContent(w.reports)
      expect(paragraphWith(main, w.neverSent)).toHaveTextContent(w.reports)
      expect(paragraphWith(main, w.readOnly)).toHaveTextContent(w.reports)
    }
  )

  it('keeps a space before “Send report” in the global edition', async () => {
    const { main } = await renderRoute('privacy', 'en')
    expect(
      paragraphWith(main, /never sent or stored either/)
    ).toHaveTextContent('feedback: “Send report”')
  })

  it('keeps a space before “Send report” in the China edition', async () => {
    setRuntimeEnv({ EDITION: 'cn', UI_DEFAULT_LANGUAGE: 'zh' })
    process.env.EDITION = 'cn'
    try {
      const { main } = await renderRoute('privacy', 'en')
      expect(
        paragraphWith(main, /never sent or stored either/)
      ).toHaveTextContent('feedback: “Send report”')
    } finally {
      delete process.env.EDITION
    }
  })

  it.each([
    ['global', 'en'],
    ['global', 'zh'],
    ['cn', 'en'],
    ['cn', 'zh'],
  ] as const)(
    'discloses direct pronunciation media requests (%s edition, %s)',
    async (edition, locale) => {
      if (edition === 'cn') {
        setRuntimeEnv({ EDITION: 'cn', UI_DEFAULT_LANGUAGE: 'zh' })
        process.env.EDITION = 'cn'
      }
      try {
        const { main } = await renderRoute('privacy', locale)
        const disclosure = sectionOf(
          main,
          /Pronunciation recordings|真人发音录音/
        )
        const claims =
          locale === 'en'
            ? [
                /only when you click/,
                /directly from Wikimedia Commons/,
                /selected recording URL/,
                /IP address/,
                /browser referrer/,
                /where applicable/,
                /browser speech synthesis/,
                /do not deliberately send.*selected sentence.*account credentials/,
              ]
            : [
                /仅在你主动点击/,
                /直接从 Wikimedia Commons/,
                /所选录音的 URL/,
                /IP 地址/,
                /浏览器来源信息/,
                /适用时/,
                /浏览器语音合成/,
                /不会主动发送.*所选句子.*账号凭据/,
              ]
        for (const claim of claims) expect(disclosure).toHaveTextContent(claim)
        expect(main).toHaveTextContent('2027-01-02')
      } finally {
        setRuntimeEnv({})
        delete process.env.EDITION
      }
    }
  )

  it.each([
    ['global', 'en'],
    ['global', 'zh'],
    ['cn', 'en'],
    ['cn', 'zh'],
  ] as const)(
    'shows the privacy policy date on the privacy page, effectiveDate on terms (%s edition, %s)',
    async (edition, locale) => {
      if (edition === 'cn') {
        setRuntimeEnv({ EDITION: 'cn', UI_DEFAULT_LANGUAGE: 'zh' })
        process.env.EDITION = 'cn'
      }
      try {
        const privacy = await renderRoute('privacy', locale)
        expect(privacy.main).toHaveTextContent(LEGAL.privacyPolicyDate)
        expect(privacy.main).not.toHaveTextContent(LEGAL.effectiveDate)
        privacy.unmount()

        const terms = await renderRoute('terms', locale)
        expect(terms.main).toHaveTextContent(LEGAL.effectiveDate)
        expect(terms.main).not.toHaveTextContent(LEGAL.privacyPolicyDate)
      } finally {
        setRuntimeEnv({})
        delete process.env.EDITION
      }
    }
  )
})
