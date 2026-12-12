// Legal-page constants (LAUNCH-CHECKLIST §6.2). Same idea as site.ts: every
// value that a lawyer, a Chrome Web Store reviewer or a Stripe reviewer will
// check lives HERE, so launch prep is a single-file review instead of a grep
// through three pages of prose.
//
// ⚠️ Every `TODO` below must be a real value before the site goes public.
// A privacy policy naming the wrong entity, or no entity, is worse than
// none: it is a representation to users and to two review processes.

import { CN_EDITION_PROFILE } from './cnEdition'
import { currentEdition } from './runtimeEnv'
import { SITE } from './site'

export const LEGAL = {
  // --- Who operates the service -------------------------------------------
  // Catglish is run by ONE PERSON, not a company (decided 2026-09-18). That
  // is a legitimate and common way to publish a browser extension, and the
  // pages say so plainly rather than using a corporate "we" that implies an
  // entity that does not exist.
  //
  // GDPR would call this person the "controller"; Stripe calls them the
  // merchant of record. The name here must match the Chrome Web Store
  // developer account and the payment account, or both reviews raise it.
  // Exactly as it appears on the passport, given-name first and in caps.
  // Matching the travel document is what keeps this consistent with the
  // Chrome Web Store developer account and the payment account; a mismatch
  // is something either review can stop on.
  operatorName: 'YUE WANG',
  /** Filled into sentences like "operated by {operatorName}, {operatorRole}". */
  operatorRole: 'an independent developer',
  operatorRoleZh: '一名独立开发者',
  /**
   * Country of residence, which is what governs the Terms for a person
   * rather than a company. No street address is published: an individual's
   * home address does not belong on a public page, and neither the Chrome
   * Web Store nor Stripe requires it to be published -- they collect it
   * privately during verification.
   */
  jurisdiction: "the People's Republic of China",
  jurisdictionZh: '中华人民共和国',

  // --- Contact ------------------------------------------------------------
  // On catglish.com (LAUNCH-CHECKLIST §0.1). ⚠️ Both mailboxes must exist
  // and be monitored before launch: Chrome Web Store lists the contact
  // address publicly, and this is where deletion and refund requests
  // arrive. Cloudflare Email Routing is enough.
  contactEmail: 'support@catglish.com',
  privacyEmail: 'privacy@catglish.com',

  // --- Where the data physically lives ------------------------------------
  // Required disclosure. Users' data sits on this server, so name the actual
  // region, not "the cloud".
  hostingProvider: 'Amazon Web Services (AWS)',
  // LAUNCH-CHECKLIST §0.2: AWS EC2 ap-northeast-1, single instance.
  hostingRegion: 'ap-northeast-1 (Tokyo, Japan)',

  // --- Dates --------------------------------------------------------------
  // "Last updated" is load-bearing: a policy with no date cannot be shown to
  // have been in force when a given user signed up.
  effectiveDate: '2026-11-26',
  // Both editions' privacy pages show this date instead (error reports to
  // Sentry, ADR-117; definition reports, ADR-076). The other legal pages keep
  // `effectiveDate`.
  privacyPolicyDate: '2026-12-11',

  // --- Commercial terms referenced by the pages ---------------------------
  /** No-questions-asked window for a first subscription charge. */
  subscriptionRefundDays: 7,
  /** Target turnaround for a refund decision, in business days. */
  refundResponseDays: 5,
} as const

/**
 * The AI provider that user-selected text is sent to IN PRODUCTION.
 *
 * Named explicitly, and in the policy itself, because "a third-party AI
 * provider" is not a disclosure -- where the text goes is exactly what a
 * reader of a privacy policy is trying to find out.
 *
 * 2026-09-23: switched from Amazon Bedrock (Anthropic's Claude) to DeepSeek.
 * Bedrock hit two launch-day blockers (Anthropic's one-time Bedrock
 * use-case-details gate, and aitranslate/bedrock never having implemented
 * rephrase) -- see enx-api/aitranslate/openrouter/'s package comment.
 * Requests are routed through OpenRouter (an API aggregator, not named here
 * as its own sub-processor by product decision) to DeepSeek, which is the
 * entity that actually runs the model and sees the text. `location` is
 * DeepSeek's own processing location, which is NOT the same as
 * `LEGAL.hostingRegion` -- unlike Bedrock (an AWS service in the same
 * region as our EC2 host), DeepSeek runs in mainland China. Any page that
 * used to assume "AI provider location == hostingRegion" needed its prose
 * fixed, not just this constant -- see privacy/page.tsx and
 * zh/privacy/page.tsx.
 *
 * ⚠️ `enx-api/aitranslate/` also ships bedrock, kimi, minimax, and gemini
 * providers, selected by `SENTENCE_TRANSLATE_PROVIDER`. If production is
 * ever switched to a different one, THIS CONSTANT AND THE SUB-PROCESSOR
 * LIST MUST CHANGE IN THE SAME COMMIT -- a policy naming the wrong
 * recipient of user text is a false statement, not a stale doc.
 */
export const AI_PROVIDER = {
  name: 'DeepSeek',
  entity:
    'Hangzhou DeepSeek Artificial Intelligence Basic Technology Research Co., Ltd.',
  // Separate from `entity` (not just a translation of it) because the
  // English privacy page is tested to contain no stray "有限公司" -- that
  // guard exists to catch a leftover corporate OPERATOR identity, but a
  // literal Chinese company-suffix substring in a third-party name would
  // trip it just the same. Keeping the Chinese name Chinese-page-only
  // keeps that guard meaningful instead of needing a carve-out.
  entityZh: '杭州深度求索人工智能基础技术研究有限公司',
  /** The model family currently in use. */
  model: 'DeepSeek-V4 (Flash)',
  /** Where DeepSeek processes the request -- see the comment above. */
  location: 'mainland China',
  locationZh: '中国大陆',
  privacyUrl:
    'https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html',
} as const

/**
 * Every third party that receives personal data, and what it gets.
 *
 * Each row carries both languages. Keeping them in one object is what makes
 * a half-done translation visible in review: adding a provider without its
 * `*Zh` fields is a type error, not a Chinese page that quietly falls back
 * to English.
 *
 * GDPR calls these sub-processors and requires them listed; Chrome Web Store
 * asks the same question in different words. Keeping the list in code means
 * adding an integration puts this file in the diff.
 */
export type Subprocessor = {
  name: string
  purpose: string
  purposeZh: string
  data: string
  dataZh: string
  location: string
  locationZh: string
  url: string
}

export const SUBPROCESSORS = [
  {
    name: 'Clerk',
    purpose: 'Sign-in and account management',
    purposeZh: '登录与账号管理',
    data: 'Email address, authentication events',
    dataZh: '邮箱地址、登录事件',
    location: 'United States',
    locationZh: '美国',
    url: 'https://clerk.com/legal/privacy',
  },
  {
    name: 'Stripe',
    purpose: 'Payments and subscriptions',
    purposeZh: '支付与订阅',
    data: 'Email address, payment details, billing history',
    dataZh: '邮箱地址、支付信息、账单记录',
    location: 'United States',
    locationZh: '美国',
    url: 'https://stripe.com/privacy',
  },
  {
    name: `${AI_PROVIDER.name} (${AI_PROVIDER.model})`,
    purpose: 'Sentence and in-context translation',
    purposeZh: '整句与语境内翻译',
    data: 'The sentence or phrase you select, and the word you clicked',
    dataZh: '你划选的句子或短语，以及你点击的那个词',
    location: AI_PROVIDER.location,
    locationZh: AI_PROVIDER.locationZh,
    url: AI_PROVIDER.privacyUrl,
  },
  {
    name: 'Sentry',
    purpose: 'Error reporting',
    // This entry must match the filtering of ADR-117 Decision 3: errors only,
    // no tracing, a cleaned page address (ADR-076 Decision 3), and none of
    // the excluded content. Change the filtering and this text together.
    purposeZh: '错误报告',
    data: 'Error type and stack-trace positions, app version, browser name and version, the address of the page where the error happened (cleaned: origin and path only, with the query, fragment and login details removed, and path segments that look like tokens, email addresses or IDs replaced), and your user ID when the app has one. A report never includes the error message text, the page’s text, its title, text you select, the words or sentences you look up, screenshots, your email address or your IP address',
    dataZh:
      '错误类型和调用栈位置、应用版本、浏览器名称和版本、出错页面的地址（经过清理：只保留来源和路径，去掉查询参数、片段和登录信息，路径中像令牌、邮箱或 ID 的部分会被替换），以及你的用户 ID（应用有用户 ID 时才带上）。报告从不包含错误信息文字、页面的正文、页面的标题、你划选的文字、你查询的单词或句子、截图、你的邮箱或你的 IP 地址',
    location: 'United States',
    locationZh: '美国',
    url: 'https://sentry.io/privacy/',
  },
  {
    name: 'Resend',
    purpose: 'Transactional email',
    purposeZh: '事务邮件',
    data: 'Email address and the content of the email we send you',
    dataZh: '邮箱地址和我们发给你的邮件内容',
    location: 'United States',
    locationZh: '美国',
    url: 'https://resend.com/legal/privacy-policy',
  },
  {
    name: 'Amazon Web Services',
    purpose: 'Hosting',
    purposeZh: '服务器托管',
    data: 'All data described in this policy',
    dataZh: '本政策中描述的全部数据',
    location: LEGAL.hostingRegion,
    locationZh: LEGAL.hostingRegion,
    url: 'https://aws.amazon.com/privacy/',
  },
] as const satisfies readonly Subprocessor[]

/**
 * The China edition's legal data (#1425; ADR-035 Decisions 3 and 5, ADR-036,
 * ADR-113). The operator, site name, addresses and hosting come from
 * CN_EDITION_PROFILE; this holds what only the legal pages need.
 */
export const CN_LEGAL = {
  // Independent of the mailbox addresses in the profile.
  websiteDomain: 'catglish.net',
  // The browser whose extension settings the privacy policy points to.
  browser: 'Microsoft Edge',
  // The AI provider the China edition calls directly (no aggregator).
  ai: {
    ...AI_PROVIDER,
    // The model the direct deployment calls (the default of
    // enx-api/aitranslate/deepseek). Kept apart from the global label so a
    // global model change does not silently change this disclosure.
    model: 'DeepSeek-V4.1-Flash',
    // The model filing number, for the model above; null until the owner
    // confirms both against the filing before the public AI launch (ADR-035
    // Decision 5.3). The disclosure line is omitted while it is null.
    filingNumber: null as string | null,
  },
  subprocessors: [
    {
      name: CN_EDITION_PROFILE.hosting.provider,
      purpose: 'Hosting',
      purposeZh: '服务器托管',
      data: 'All data described in this policy',
      dataZh: '本政策中描述的全部数据',
      location: `Mainland China (${CN_EDITION_PROFILE.hosting.region})`,
      locationZh: `中国大陆（${CN_EDITION_PROFILE.hosting.region}）`,
      url: 'https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy',
    },
    {
      name: 'Tencent / WeChat',
      purpose: 'WeChat sign-in and WeChat Pay',
      purposeZh: '微信登录与微信支付',
      data: 'Your WeChat unionid for sign-in, and the payment details of a WeChat Pay top-up',
      dataZh: '用于登录的微信 unionid，以及微信支付充值的支付信息',
      location: 'Mainland China',
      locationZh: '中国大陆',
      url: 'https://www.wechat.com/en/privacy_policy.html',
    },
    {
      name: 'Alipay',
      purpose: 'Payments',
      purposeZh: '支付',
      data: 'The payment details of an Alipay top-up',
      dataZh: '支付宝充值的支付信息',
      location: 'Mainland China',
      locationZh: '中国大陆',
      url: 'https://www.alipay.com/',
    },
    {
      name: AI_PROVIDER.name,
      purpose: 'Sentence and in-context translation',
      purposeZh: '整句与语境内翻译',
      data: 'The sentence or phrase you select, and the word you clicked',
      dataZh: '你划选的句子或短语，以及你点击的那个词',
      location: AI_PROVIDER.location,
      locationZh: AI_PROVIDER.locationZh,
      url: AI_PROVIDER.privacyUrl,
    },
  ] as const satisfies readonly Subprocessor[],
}

/** What the legal pages print for the running edition. */
export type EditionLegal = {
  edition: 'global' | 'cn'
  operator: string
  siteName: string
  websiteDomain: string
  browser: string
  contactEmail: string
  privacyEmail: string
  ai: typeof CN_LEGAL.ai
  subprocessors: readonly Subprocessor[]
}

/**
 * The legal data of the deployment's edition, read per call (the edition is a
 * runtime setting). The shared sections of each legal page print these values;
 * the sections that differ by edition branch on `edition`.
 */
export function editionLegal(): EditionLegal {
  if (currentEdition() === 'cn') {
    return {
      edition: 'cn',
      operator: CN_EDITION_PROFILE.operator,
      siteName: CN_EDITION_PROFILE.siteName,
      websiteDomain: CN_LEGAL.websiteDomain,
      browser: CN_LEGAL.browser,
      contactEmail: CN_EDITION_PROFILE.contactEmail,
      privacyEmail: CN_EDITION_PROFILE.privacyEmail,
      ai: CN_LEGAL.ai,
      subprocessors: CN_LEGAL.subprocessors,
    }
  }
  return {
    edition: 'global',
    operator: LEGAL.operatorName,
    siteName: SITE.name,
    websiteDomain: 'catglish.com',
    browser: 'Chrome',
    contactEmail: LEGAL.contactEmail,
    privacyEmail: LEGAL.privacyEmail,
    ai: { ...AI_PROVIDER, filingNumber: null },
    subprocessors: SUBPROCESSORS,
  }
}
