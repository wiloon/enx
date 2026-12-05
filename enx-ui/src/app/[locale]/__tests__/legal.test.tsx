import { screen } from '@testing-library/react'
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
import { AI_PROVIDER, LEGAL, SUBPROCESSORS } from '@/lib/legal'
import { SITE } from '@/lib/site'

// SiteHeader renders HeaderAuthLinks, which reads the auth context.
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ isLoaded: true, isSignedIn: false }),
}))

// The header's Chrome Store button asks whether the extension is installed;
// the real check resolves after render and has nothing to do with these pages.
jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

// The pages carry the site header and footer, which read UI messages. The
// page bodies are written per language and need none.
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
        /Share my article choices/,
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
      'English',
      PrivacyPolicyPage,
      {
        intro: /never sent or stored either/,
        row: /^Feedback you send us/,
        section: /You can also write to us/,
      },
      [/Send feedback/, /edit or clear it|edit it or clear it/],
      [
        /Send feedback/,
        /app version/,
        /browser.s name and major version/,
        /learning mode/,
        /site adapter/,
        /picked the article yourself|picked by you/,
      ],
      /never send the page.s text, its title or a screenshot/,
    ],
    [
      'Chinese route',
      PrivacyPolicyZhPage,
      {
        intro: /页面的网址和标题也从不发送/,
        row: /^你发给我们的反馈/,
        section: /你也可以用「Send feedback」/,
      },
      [/Send feedback/, /修改或清空/],
      [
        /Send feedback/,
        /应用版本/,
        /浏览器名称和主版本号/,
        /学习模式/,
        /站点适配器/,
        /自动识别还是你自己选的/,
      ],
      /从不发送页面的正文、标题或截图/,
    ],
  ])(
    'discloses written feedback and what it carries, on the %s page',
    (_locale, Page, passages, introClaims, contextClaims, notSent) => {
      render(<Page />)

      const intro = screen.getByText(passages.intro)
      for (const claim of introClaims) expect(intro).toHaveTextContent(claim)
      const row = screen.getByText(passages.row)
      for (const claim of contextClaims) expect(row).toHaveTextContent(claim)
      const section = screen.getByText(passages.section)
      for (const claim of [...introClaims, ...contextClaims, notSent]) {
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
  it('links all three legal pages, because reviewers go looking for them', () => {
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
    expect(screen.getByRole('link', { name: '中文条款' })).toHaveAttribute(
      'href',
      '/zh/terms'
    )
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
    expect(screen.getByRole('link', { name: 'English terms' })).toHaveAttribute(
      'href',
      '/terms'
    )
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

  it('links the Chinese footer to unprefixed pages and the English terms under /en', () => {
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
    expect(screen.getByRole('link', { name: 'English terms' })).toHaveAttribute(
      'href',
      '/en/terms'
    )
  })

  it('links the English footer under /en and the Chinese terms unprefixed', () => {
    renderWithIntl(<SiteFooter />)

    expect(
      screen.getByRole('link', { name: 'Privacy Policy' })
    ).toHaveAttribute('href', '/en/privacy')
    expect(screen.getByRole('link', { name: '中文条款' })).toHaveAttribute(
      'href',
      '/terms'
    )
  })

  it.each([
    ['privacy', PrivacyPolicyPage, PrivacyPolicyZhPage],
    ['terms', TermsPage, TermsZhPage],
    ['refund', RefundPolicyPage, RefundPolicyZhPage],
    ['data-sources', DataSourcesPage, DataSourcesZhPage],
  ])(
    '%s links straight to the other language and keeps its own links in language',
    (name, En, Zh) => {
      const en = render(<En />)
      expect(screen.getByRole('link', { name: /Chinese/ })).toHaveAttribute(
        'href',
        `/${name}`
      )
      const enHrefs = Array.from(en.container.querySelectorAll('main a'))
        .map((a) => a.getAttribute('href') ?? '')
        .filter((href) => href.startsWith('/'))
      expect(enHrefs.filter((href) => !href.startsWith('/en/'))).toEqual([
        `/${name}`,
      ])
      en.unmount()

      const zh = render(<Zh />)
      expect(screen.getByRole('link', { name: /英文/ })).toHaveAttribute(
        'href',
        `/en/${name}`
      )
      const zhHrefs = Array.from(zh.container.querySelectorAll('main a'))
        .map((a) => a.getAttribute('href') ?? '')
        .filter((href) => href.startsWith('/'))
      expect(zhHrefs.filter((href) => href.startsWith('/en/'))).toEqual([
        `/en/${name}`,
      ])
    }
  )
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

  it.each(pairs)('%s links to the other language', (_n, En, Zh) => {
    const en = render(<En />)
    expect(screen.getByRole('link', { name: /Chinese/ })).toBeInTheDocument()
    en.unmount()

    render(<Zh />)
    expect(screen.getByRole('link', { name: /英文/ })).toBeInTheDocument()
  })

  // ADR-098: Wiktionary CC BY-SA 4.0 attribution on /data-sources.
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
      screen.getByText(/delete your account at any time on the Settings page/)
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
