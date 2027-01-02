import type { Metadata } from 'next'
import {
  LegalPage,
  List,
  RefundPolicyLink,
  Section,
  Term,
  legalHref,
} from '@/components/site/LegalPage'
import { CN_EDITION_PROFILE } from '@/lib/cnEdition'
import { LEGAL, editionLegal } from '@/lib/legal'
import { AppDestinations, FeedbackControls } from '../../../../messages/en.json'

// 隐私政策（中文版）。LAUNCH-CHECKLIST §6.2b。
//
// ⚠️ 这是 /privacy 的翻译，两份必须逐节对应 ——
// app/[locale]/__tests__/legal.test.tsx 里有一条测试比对两版的小节数量，改了一边没改另一边会红。
//
// ⚠️ 中文版声明「以中文版为准」（见 LegalPage 的 translationNote）。运营者常居
// 中国大陆、管辖写中国法、用户是中文用户，真出争议时法院看的就是用户实际读到
// 的那一版。所以这里的措辞不是「译得差不多就行」。
//
// The China edition (EDITION=cn, #1425) reuses the shared sections with values
// from editionLegal(); only the sections that differ branch on `cn`.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `隐私政策 — ${siteName}`,
    description: `${siteName} 如何处理你的数据：收集什么、刻意不收集什么、还有谁会拿到。`,
  }
}

export default function PrivacyPolicyZhPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  const name = L.siteName
  const settingsLabel = `「设置」（${AppDestinations.settings}）`
  const accountFeedbackLabel = `「发送反馈」（${FeedbackControls.accountMenu}）`

  const storedRows: string[][] = [
    cn
      ? ['你的微信 unionid 与账号标识', '用于登录你的账号', '账号存续期间']
      : [
          '邮箱地址与账号标识',
          '用于登录，以及就账号事宜联系你',
          '账号存续期间',
        ],
    [
      '你查过的词、查询次数、以及你是否已标记为「认识」',
      '这就是你的生词本和复习计划',
      '账号存续期间',
    ],
    [
      '你粘贴进阅读器的文本',
      '方便你回头再读',
      '7 天后自动删除（最多保留最近 50 篇）',
    ],
    [
      '你保存的每个页面的网址和标题，以及保存时间',
      `你在 ${L.websiteDomain} 上的收藏列表，方便你在任何设备上回到这个页面`,
      '直到你删除为止（最多 1000 个页面）',
    ],
    [
      '每日总量：阅读词数、文章数、查词次数',
      '阅读统计页上的图表',
      '账号存续期间',
    ],
    [
      '查词事件：每次查词的时间和时区 —— 不含查的是哪个词，也不含在哪个页面',
      `阅读统计页上的查词次数，以及统计每天有多少人在用 ${name}`,
      '最多保留 100 天，之后自动删除，只保留按天的查词次数',
    ],
    [
      '每日查词用量：每天一个计数，记录你用了多少每日查词上限、被拒了多少 —— 不含查的是哪些词，也不含在哪个页面',
      '执行每日查词上限，并了解有多少人会用到上限',
      '最多保留 100 天，之后自动删除',
    ],
    [
      '免登录查词用量：不登录查词时，扩展生成的随机标识的哈希值，以及当天的查词次数 —— 不含查的是哪些词，不含在哪个页面，也不含你的 IP 地址',
      '执行免登录查词的每日上限',
      '最多保留 2 天，之后自动删除',
    ],
    [
      `你发给我们的反馈：你在扩展弹窗里用「发送反馈」（Send feedback）或在网站账号菜单里用${accountFeedbackLabel}写下的内容，你在 ${name} 读不了的页面上点「发送报告」（Send report）时的页面，或者你报告释义问题时的单词、释义来源和语言，以及你看到的释义。随之保存：页面地址（经过清理，发送前显示给你，可修改或清空）、出了什么问题、应用版本、浏览器名称和主版本号，以及从扩展发送时：学习模式是否开启、用哪个站点适配器读取页面、文章是自动识别还是你自己选的。如果你开启了正文选择分享，还有你确认的每个选择：清理后的页面地址、正文的选择器、自动识别的结果和扩展版本`,
      '以便我们发现和修复问题',
      '不会自动删除；注销账号时一并删除',
    ],
    cn
      ? [
          '积分余额、充值订单记录，以及每次 AI 调用的记录（哪个功能、花了多少）',
          '计费，以及让你看到积分花在了哪里',
          '账号存续期间；税务与会计法规要求的期限另计',
        ]
      : [
          '订阅状态、积分余额，以及每次 AI 调用的记录（哪个功能、花了多少）',
          '计费，以及让你看到积分花在了哪里',
          '账号存续期间；税务与会计法规要求的期限另计',
        ],
    ...(cn
      ? []
      : [
          [
            '网站和扩展在出错时发给 Sentry 的错误报告：错误类型和调用栈位置、应用版本、你的浏览器名称和版本、出错页面的地址（经过清理：只保留来源和路径，去掉查询参数、片段和登录信息，路径中像令牌、邮箱或 ID 的部分会被替换），以及你的用户 ID（应用有用户 ID 时才带上）。从不包含错误信息文字、页面的正文、页面的标题、你划选的文字、你查询的单词或句子、截图、你的邮箱或你的 IP 地址',
            '用于发现和修复缺陷',
            '按 Sentry 的保留期',
          ],
        ]),
  ]

  return (
    <LegalPage
      locale="zh"
      title="隐私政策"
      chineseGoverns
      lastUpdated={LEGAL.privacyPolicyDate}
      intro={`${name} 是一个阅读工具，这意味着它会看到你在读什么。本页说清楚：这里面有多少被留下了，又有多少被刻意丢掉了。`}
    >
      <Section heading="我们是谁">
        {cn ? (
          <>
            <p>
              {name} 由 <Term>{L.operator}</Term>{' '}
              开发和运营，该公司注册于中国大陆。
              本页说「我们」的时候，指的就是这家公司。
            </p>
            <p>
              你的数据只经过运营者和下面列出的服务商之手，再没有别人。
              本政策相关的任何事情，包括要求删除你的数据，请写信到{' '}
              <Term>{L.privacyEmail}</Term>。
            </p>
          </>
        ) : (
          <>
            <p>
              {name} 由 <Term>{L.operator}</Term> 一个人开发和运营，
              {LEGAL.operatorRoleZh}，常居{LEGAL.jurisdictionZh}。
              没有公司，也没有团队 —— 本页说「我们」的时候，指的是一个人。
            </p>
            <p>
              这一点有实际意义：你的数据只经过这一个人和下面列出的服务商之手，再没有别人。
              本政策相关的任何事情，包括要求删除你的数据，请写信到{' '}
              <Term>{L.privacyEmail}</Term>。
            </p>
          </>
        )}
      </Section>

      <Section heading="一句话版本">
        <List
          items={[
            <>
              我们保存<Term>你查过的词</Term>，因为那就是生词本 ——
              它本身就是产品。
            </>,
            <>
              我们保存你读了多少的<Term>每日总量</Term>。我们不保存你是
              <Term>在哪个页面</Term>上读的。
            </>,
            <>
              当你在某个页面上点<Term>「保存」</Term>
              时，我们把这个页面的网址和标题存进你的收藏列表，直到你删除为止。
            </>,
            cn ? (
              <>
                当你要求翻译整句时，那句话会被直接发送给{' '}
                <Term>{L.ai.name}</Term>，处理位置在{L.ai.locationZh}
                。我们不留副本。
              </>
            ) : (
              <>
                当你要求翻译整句时，那句话会被发送到 <Term>{L.ai.name}</Term>{' '}
                运行的 AI 模型，处理位置在
                {L.ai.locationZh}。我们不留副本。
              </>
            ),
            <>我们不出售你的数据，也不用它做广告。</>,
          ]}
        />
      </Section>

      <Section heading="扩展在你访问的网页上做了什么">
        <p>
          只有当<Term>你为某个页面主动开启</Term>（点工具栏按钮或右键菜单）时，
          扩展才会在该页面上工作。它不会在你打开的每个网站上后台运行。
        </p>
        <p>
          开启之后，它<Term>在你的浏览器里</Term>
          读取正文，找出页面上的英文单词，
          并给值得学的词加下划线。这段文本在本地处理。离开你浏览器的只有：
        </p>
        <List
          items={[
            <>
              仅限<Term>旧版扩展</Term>：页面上的<Term>单词列表</Term>
              ，以便我们返回每个词的复习状态（不含释义）。当前版本不发送页面上的单词，而是下载你的
              <Term>复习列表</Term>，即你查过、尚未标为已认识的词；
            </>,
            <>
              你<Term>点击</Term>的词，用于查询；
            </>,
            <>
              你<Term>划选</Term>并要求翻译的句子或短语；
            </>,
            <>
              页面的网址和标题，仅当你点<Term>「保存」</Term>
              把它存进收藏列表时{cn ? '。' : '；'}
            </>,
            ...(cn
              ? []
              : [
                  <>
                    出错时发给 Sentry 的<Term>错误报告</Term>
                    ，其中带有清理后的页面地址（见下文「还有谁会收到你的数据」）。
                  </>,
                ]),
          ]}
        />
        <p>
          安装扩展并不会让它获得所有网站的访问权限。它
          <Term>一次只为一个网站</Term>
          向你申请权限，而且只在你选择让 {name} 在该网站上自动开启时才申请；
          你随时可以在 {L.browser} 的扩展设置里收回。页面的全文
          <Term>从不发送到我们的服务器</Term>
          。页面的网址和标题也从不发送、从不保存，除非你点「保存」收藏这个页面，
          {cn
            ? ''
            : '或者出错时发给 Sentry 的错误报告带上清理后的页面地址（不含标题），'}
          或者把它作为反馈发给我们：在
          {name} 读不了的页面上点{'「发送报告」（Send report）'}
          ，或者在扩展弹窗里点{'「发送反馈」（Send feedback）'}
          ，或在网站账号菜单里点{accountFeedbackLabel}
          ，或者在单词释义上点{'「报告问题」（Report a problem）'}
          ——发送前你会看到清理后的地址，可以修改或清空；或者在你同意后分享你手动选择的正文（见下文）。
        </p>
      </Section>

      <Section heading={`不登录账号使用 ${name}`}>
        <p>
          不登录也可以点击单词查看词典释义。不登录账号使用 {name}{' '}
          时，我们会收到你点击的单词、扩展生成的随机设备标识，以及你的 IP
          地址。这个标识是随机生成的，不是从你的设备、浏览器或任何关于你的信息推算出来的。
        </p>
        <p>
          我们只用这个标识和 IP
          地址来限制不登录时每天能查多少次。这个标识只以哈希形式保存，最多 2
          天。我们不会把你的 IP
          地址存入数据库或应用日志，我们的托管服务商可能会为传送请求而处理它。你点击的单词查完即弃，不会保存，也不会加入任何生词本。不登录的查词从不使用
          AI 服务商。
        </p>
      </Section>

      <Section heading="我们保存什么">
        {cn && (
          <p>
            账号、AI、充值和退款功能仅在你所用的部署提供它们时适用。提供登录时，你通过我们自建的
            Logto 进行微信登录。它给我们的是你的微信
            unionid，即你的微信账号的稳定标识。微信登录不会提供邮箱地址或手机号，我们也不会索取。
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-foreground">
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-medium">数据</th>
                <th className="py-2 pr-4 font-medium">为什么</th>
                <th className="py-2 font-medium">保存多久</th>
              </tr>
            </thead>
            <tbody>
              {storedRows.map(([data, why, kept]) => (
                <tr key={data} className="border-b border-border/60 align-top">
                  <td className="py-3 pr-4">{data}</td>
                  <td className="py-3 pr-4">{why}</td>
                  <td className="py-3">{kept}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section heading="我们刻意不保存什么">
        <p>
          阅读统计只由「天」级别的汇总数字构成。除下文说明的两种例外，我们的数据库里
          <Term>没有任何一列</Term>
          存放下面这些东西，所以也就无从交出、无从泄露、无从被调取：
        </p>
        <List
          items={[
            '你读过的任何页面的网址（URL）',
            '你读过的任何页面的域名或标题',
            '你读过的任何页面的正文',
            '你在一天中什么时刻阅读 —— 阅读只有按自然日的总数。唯一更细的记录是每次查词的时间，最多保留 100 天（见上表）',
            '你的地理位置，或任何设备指纹',
          ]}
        />
        <p>两种例外都是你自己一个一个交给我们的页面。</p>
        <p>
          第一种是你保存的页面。当你在扩展里点「保存」时，我们把这个页面的网址、标题和保存时间存进你的收藏列表。
          存之前，网址里的登录信息、「#」之后的部分和跟踪参数（例如{' '}
          <code>utm_source</code>）会被去掉。我们不保存页面的正文。
          我们的应用没有任何界面能让你以外的人浏览你的收藏列表。你可以在
          {L.websiteDomain} 的「收藏的链接」（{AppDestinations.savedPages}）
          页面修改收藏链接的标题或删除它，在删除它（或注销账号）之前它会一直保留。
          你只是读过、没有点「保存」的页面，我们这边不会留下任何记录
          {cn
            ? ''
            : '（出错时发给 Sentry 的错误报告可能带有出错页面清理后的地址）'}
          ：你的浏览记录从不上传。
        </p>
        <p>
          第二种是你发给我们的反馈。当 {name}{' '}
          无法处理某个页面时，扩展会询问是否把该页面的地址发给我们。
          它会完整显示将要发送的内容，你点击{'「发送报告」（Send report）'}
          之前不会发送任何东西。地址只保留站点和路径部分
          （不含查询参数、片段和登录信息），路径里像邮箱或长令牌这样可能指向个人的部分会被替换为占位符。
          我们连同页面失败的原因和扩展版本一起保存。
          它只用于发现和修复问题，不用于统计或用户画像。
        </p>
        <p>
          你也可以在扩展弹窗里用「发送反馈」（Send feedback），或在{' '}
          {L.websiteDomain} 的账号菜单里用{accountFeedbackLabel}
          给我们写信。我们保存你写的内容和你当时所在页面的地址，地址按同样的规则清理；发送前表单会显示这个地址，你可以修改或清空。
          随之保存的还有应用版本、浏览器名称和主版本号，以及从扩展发送时：学习模式是否开启、用哪个站点适配器读取页面、文章是自动识别还是你自己选的。
          我们从不发送页面的正文、标题或截图。
        </p>
        <p>
          反馈会关联你的账号，以便我们跟进、也便于限制单个账号的发送量。反馈不会自动删除，我们处理完之后也不会；注销账号时一并删除。
        </p>
        <p>
          扩展还可以分享你手动选择的正文，帮助我们改进自动识别。这项分享默认关闭：你第一次选择正文时，扩展会先问你；之后你随时可以在扩展的选项页里用
          {'「分享我的正文选择」（Share my article choices）'}
          更改。开启分享后，你确认的每个能在该站点记住的选择会发送：按同样规则清理的页面地址、标识你所选正文的选择器、自动识别的结果，以及扩展版本。我们从不发送页面的正文或标题。
          分享的选择属于反馈：它关联你的账号，保留到你注销账号为止。关闭分享会停止以后的发送；已经分享的选择保留到你注销账号为止。
        </p>
        <p>
          除你保存的页面、你发送的反馈和你同意分享的正文选择外，你在读哪篇文章，是只有你自己的浏览器知道、而我们的服务器从不得知的事。
        </p>
      </Section>

      <Section heading="整句翻译与 AI">
        <p>
          {cn ? (
            <>
              当你划选一个句子或短语并要求翻译时，这段文本 ——
              以及你点击的那个词（如果有） —— 会被直接发送给{' '}
              <Term>{L.ai.name}</Term>（{L.ai.entityZh}），由其在{' '}
              <Term>{L.ai.locationZh}</Term> 运行 <Term>{L.ai.model}</Term>{' '}
              模型处理，中间没有其他 AI 服务商或聚合平台。
            </>
          ) : (
            <>
              当你划选一个句子或短语并要求翻译时，这段文本 ——
              以及你点击的那个词（如果有） —— 会被发送到{' '}
              <Term>{L.ai.name}</Term>（{L.ai.entityZh}） 运行的{' '}
              <Term>{L.ai.model}</Term> 模型，处理位置在{' '}
              <Term>{L.ai.locationZh}</Term>。
            </>
          )}
          这只在你明确划选文本时发生，不会在你阅读过程中发生。
        </p>
        {cn && L.ai.filingNumber && <p>模型备案号：{L.ai.filingNumber}</p>}
        <p>
          我们不在服务器上保存这个句子或它的译文。我们保存的是一条计费记录：
          这次调用发生了、花了多少、在什么时候 —— 不包含内容。
          {L.ai.name} 对该文本的处理适用{' '}
          <a
            href={L.ai.privacyUrl}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4 hover:text-foreground"
          >
            其隐私政策
          </a>
          。如果你希望完全没有文本离开浏览器，就不要使用整句翻译功能 ——
          查词和高亮不涉及任何 AI 服务商。
        </p>
      </Section>

      <Section heading="还有谁会收到你的数据">
        <p>我们使用下列服务商。每一家只收到它完成本职工作所必需的内容。</p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-foreground">
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-medium">服务商</th>
                <th className="py-2 pr-4 font-medium">收到什么</th>
                <th className="py-2 font-medium">位于</th>
              </tr>
            </thead>
            <tbody>
              {L.subprocessors.map((p) => (
                <tr
                  key={p.name}
                  className="border-b border-border/60 align-top"
                >
                  <td className="py-3 pr-4">
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-4 hover:text-foreground"
                    >
                      {p.name}
                    </a>
                    <div className="text-xs">{p.purposeZh}</div>
                  </td>
                  <td className="py-3 pr-4">{p.dataZh}</td>
                  <td className="py-3">{p.locationZh}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {cn ? (
            '我们不出售个人信息，也不与广告商或数据经纪商共享。仅在法律强制要求、或为防止服务被滥用时，我们才会披露数据。'
          ) : (
            <>
              这些服务商位于中国境外，因此使用 {name} 会涉及
              <Term>个人信息向境外提供</Term>
              。我们在此明确告知接收方、处理目的与数据类型；
              你注册使用即表示对此单独同意。我们不出售个人信息，也不与广告商或数据经纪商共享。
              仅在法律强制要求、或为防止服务被滥用时，我们才会披露数据。
            </>
          )}
        </p>
        <p>
          {cn
            ? `${name} 的运营方为客服和账务目的，可以查看你的账号与账单数据，包括微信 unionid、积分余额、充值订单和积分流水。`
            : `${name} 的运营方为客服和账务目的，可以查看你的账号与账单数据，包括邮箱、套餐、积分余额和积分流水。`}
        </p>
      </Section>

      <Section heading="真人发音录音">
        <p>
          在网站和扩展中，仅在你主动点击发音按钮时，浏览器才可能直接从 Wikimedia
          Commons 请求获得许可的音频。Wikimedia 会收到所选录音的 URL
          和常规连接信息，包括 IP 地址及适用时的浏览器来源信息。
          我们不会主动发送你的所选句子或账号凭据给媒体提供方。如果录音不可用或无法开始播放，则回退到浏览器语音合成。
        </p>
        {cn && <p>这些直接媒体请求可能涉及跨境传输。</p>}
      </Section>

      <Section heading="支付">
        {cn ? (
          <p>
            充值通过<Term>支付宝和微信支付</Term>
            完成。你的支付账户信息从不到达我们的服务器 ——
            由支付平台处理，只回传给我们订单结果。 退款事宜见{' '}
            <RefundPolicyLink locale="zh" />。
          </p>
        ) : (
          <p>
            支付由 <Term>Stripe</Term> 处理。你的卡号从不到达我们的服务器 ——
            Stripe
            处理它，只回传给我们一个客户编号、你的订阅状态，以及用于显示的后四位。
            退款事宜见 <RefundPolicyLink locale="zh" />。
          </p>
        )}
      </Section>

      <Section heading="你的数据存放在哪里">
        {cn ? (
          <p>
            我们的服务器和数据库运行在{' '}
            <Term>阿里云杭州地域（{CN_EDITION_PROFILE.hosting.region}）</Term>
            ，位于中国大陆。上表中的服务商也都在中国大陆运行，通过这些服务商处理的数据不涉及跨境传输。直接发音媒体请求可能涉及跨境传输，见上文。
          </p>
        ) : (
          <p>
            我们的服务器和数据库运行在 {LEGAL.hostingProvider} 的{' '}
            <Term>{LEGAL.hostingRegion}</Term>
            。上面列出的服务商各自运行在它们自己的区域， 因此使用 {name}{' '}
            会涉及你的数据在不止一个国家或地区被处理。
          </p>
        )}
      </Section>

      <Section heading="你的选择和你的权利">
        <List
          items={[
            <>
              <Term>查看你的数据。</Term>
              生词本、统计和账单记录都能在应用里直接看到。
            </>,
            <>
              <Term>删除你的数据。</Term>在{settingsLabel}
              页自己注销账号，或写信到 {L.privacyEmail}
              ，由我们代为注销。删除和保留哪些数据，见下方「注销账号」。
            </>,
            <>
              <Term>导出你的数据。</Term>写信到 {L.privacyEmail}，
              我们会给你一份机器可读的副本。
            </>,
            <>
              <Term>停止扩展。</Term>它只在你主动开启的页面上工作。
              从浏览器移除它，本地处理立即全部停止。
            </>,
          ]}
        />
        <p>
          {cn
            ? `依据《个人信息保护法》（PIPL），你享有查阅、复制、更正、补充、限制或拒绝处理、要求删除，以及撤回同意的权利；撤回同意不影响此前基于同意已进行的处理。写信到 ${L.privacyEmail}，我们会响应这些请求。`
            : `你还享有查阅、复制、更正、补充、限制或拒绝处理，以及撤回同意的权利；撤回同意不影响此前基于同意已进行的处理。写信到 ${L.privacyEmail}，无论你身在何处，我们都会响应这些请求。`}
        </p>
      </Section>

      <Section heading="注销账号">
        {cn ? (
          <>
            <p>
              你可以随时在{settingsLabel}页输入 DELETE
              确认，注销账号。注销立即生效且无法撤销：你的登录账号、生词本、
              阅读统计、查词记录、保存的页面、阅读器文档、你发送的反馈、设置和邀请码都会被删除，而不是隐藏。
            </p>
            <p>注销账号之后，我们仍会保留以下记录：</p>
            <List
              items={[
                <>
                  <Term>积分账本和充值订单记录。</Term>
                  财务记录因会计、税务，以及计费、退款和争议处理的需要而保留。
                </>,
                <>
                  <Term>
                    微信 unionid
                    的带密钥哈希（HMAC），以及它所属账号的随机标识。
                  </Term>
                  用同一个微信账号重新注册不会再获得免费试用或邀请奖励，我们靠这个哈希来判断。它无法还原出你的微信
                  unionid。
                </>,
              ]}
            />
            <p>
              注销时账号里剩余的积分全部作废。如需退款，请在注销之前按
              <RefundPolicyLink locale="zh" />
              申请，该页说明了如何申请。
            </p>
          </>
        ) : (
          <>
            <p>
              你可以随时在{settingsLabel}
              页注销账号。注销立即生效且无法撤销：你的登录账号、生词本、
              阅读统计、查词记录、保存的页面、阅读器文档、你发送的反馈、设置和邀请码都会被删除，而不是隐藏。
            </p>
            <p lang="en">
              We keep the following records after account deletion:
            </p>
            <p lang="en">
              We retain the payment records Stripe sends us, including every
              webhook delivery with its full payload, subscriptions, Stripe
              Customer ownership records, and the credit ledger, for billing,
              refunds and dispute handling, including after account deletion.
              These records can contain personal data such as your name, email
              address and billing details.
            </p>
            <List
              items={[
                <>
                  <Term>积分账本和订阅记录。</Term>
                  <span lang="en">
                    Financial records are retained for accounting and tax, as
                    well as the billing purposes described above.
                  </span>
                </>,
                <>
                  <Term>Stripe 的付款记录</Term>，由 Stripe 按其自己的政策保存。
                </>,
                <>
                  <Term>
                    邮箱地址的带密钥哈希（HMAC），以及它所属账号的随机标识。
                  </Term>
                  用同一邮箱重新注册不会再获得免费试用或邀请奖励，我们靠这个哈希来判断。它无法还原出你的邮箱地址。
                </>,
              ]}
            />
            <p>
              注销时账号里剩余的积分全部作废。如需退款，请在注销之前按退款政策申请。
            </p>
          </>
        )}
      </Section>

      <Section heading="未成年人">
        <p>
          {name} 并非面向 14 岁以下儿童，我们也不会有意收集他们的数据。
          若你认为有儿童注册了账号，请联系 {L.privacyEmail}
          ，我们会予以删除。
        </p>
      </Section>

      <Section heading="本政策的变更">
        <p>
          {cn
            ? '如果我们改变了收集的内容或接收方，我们会在本页发布修订后的政策及其生效日期。'
            : '如果我们改变了收集的内容或接收方，我们会更新本页及顶部的日期；对你有实质影响的变更，会在生效前通过邮件通知你。'}
        </p>
      </Section>

      <Section heading="词典数据">
        <p>
          单词释义来自第三方词典。各来源与许可见{' '}
          <a
            href={legalHref('/data-sources', 'zh')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            数据来源
          </a>{' '}
          页。
        </p>
      </Section>

      <Section heading="联系方式">
        <p>
          隐私问题与数据请求：<Term>{L.privacyEmail}</Term>。 其他事宜：
          <Term>{L.contactEmail}</Term>。
        </p>
      </Section>
    </LegalPage>
  )
}
