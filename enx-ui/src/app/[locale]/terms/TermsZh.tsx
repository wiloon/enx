import type { Metadata } from 'next'
import {
  LegalPage,
  List,
  RefundPolicyLink,
  Section,
  Term,
  legalHref,
  sectionNumberer,
} from '@/components/site/LegalPage'
import { LEGAL, editionLegal } from '@/lib/legal'

// 用户协议（中文版）。LAUNCH-CHECKLIST §6.2b。
//
// ⚠️ 中文版声明「以中文版为准」，所以责任限制和准确性两条的措辞是有法律后果的，
// 不是英文版的顺手翻译。《民法典》第 496 条要求提供格式条款的一方对免除或减轻
// 自己责任的条款尽到提示说明义务 —— 这正是把这两条加粗、单独成节、并用平实
// 中文写出来的原因。
//
// ⚠️ 与 /terms 逐节对应，app/[locale]/__tests__/legal.test.tsx 比对两版小节数量。
//
// The China edition (EDITION=cn, #1425) reuses the shared sections and swaps
// the ones that differ. Headings are numbered in display order, so the cn
// sequence runs 1-14 without the Subscriptions section.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `用户协议 — ${siteName}`,
    description: `使用 ${siteName} 时你所同意的条款。`,
  }
}

export default function TermsZhPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  const numbered = sectionNumberer()

  return (
    <LegalPage
      locale="zh"
      enHref="/terms"
      title="用户协议"
      chineseGoverns
      intro={
        cn
          ? `本协议是你与运营 ${L.siteName} 的 ${L.operator} 之间的约定。使用本服务即表示你接受这些条款。`
          : `本协议是你与运营 ${L.siteName} 的个人 ${L.operator} 之间的约定。使用本服务即表示你接受这些条款。`
      }
    >
      <Section heading={numbered('服务内容')}>
        <p>
          {L.siteName} 是一个浏览器扩展和网站，帮助你阅读英文：
          它会给值得学的词加下划线、查询释义、翻译你划选的句子，
          并为你维护生词本和阅读统计。
        </p>
        <p>
          {cn ? (
            <>
              它由 <Term>{L.operator}</Term> 运营。
            </>
          ) : (
            <>
              它由<Term>一个人</Term>运营，{LEGAL.operatorRoleZh}
              ，不是一家公司。
            </>
          )}
          客服由运营者回复 —— 也就是说回复有多快就是多快，具体承诺见
          <RefundPolicyLink locale="zh" />
          里写明的响应时限。
        </p>
        <p>
          {cn ? (
            <>
              我们可能新增、修改或下线功能。功能变更时适用的退款，见
              <RefundPolicyLink locale="zh" />。
            </>
          ) : (
            '我们可能新增、修改或下线功能。如果我们下线了一项你正在付费使用的功能，我们会退还未使用的部分。'
          )}
        </p>
      </Section>

      <Section heading={numbered('你的账号')}>
        <p>
          使用 {L.siteName} 需要账号。你应妥善保管账号访问权限，
          并对该账号下发生的行为负责。若你认为他人取得了访问权限，请立即联系{' '}
          {L.contactEmail}。
        </p>
        <p>
          一个账号供一个人使用。不得共享凭据，也不得用一个账号为多人提供服务。
        </p>
      </Section>

      <Section heading={numbered('可接受的使用')}>
        <p>你同意不做以下事情：</p>
        <List
          items={[
            '利用本服务从事违法行为，或侵犯他人权利',
            '将释义、译文或其他输出转售、再分发，或包装成你自己的服务',
            '以超出正常阅读的方式自动化访问 —— 脚本化批量翻译、抓取我们的 API，或以程序方式对内容运行本扩展',
            '试图绕过使用限制、配额或计费',
            '干扰服务运行，或试图访问其他用户的数据',
          ]}
        />
        <p>
          违反上述任一项，我们可能暂停或关闭账号。若违反并非故意，
          我们会先告知你，并给你停止的机会。
        </p>
      </Section>

      {!cn && (
        <Section heading={numbered('订阅')}>
          <p>
            付费套餐按周期预先收费，并在每个周期结束时<Term>自动续订</Term>，
            直到你取消。你可以随时在账单页取消；取消会停止下一次续订，
            而你已付费的当前周期仍可使用到期满。
          </p>
          <p>
            价格在结账时展示。如果我们调价，调整从你的下一次续订开始生效，
            并会提前通知你。
          </p>
        </Section>
      )}

      <Section heading={numbered('积分')}>
        <p>
          AI 功能 —— 整句翻译、语境内释义和改写 —— 会消耗<Term>积分</Term>。
          {cn
            ? '积分来自你单独购买的充值，'
            : '积分随订阅发放，也可以单独购买，'}
          按应用内显示的费率消耗。
        </p>
        <p>
          积分在服务之外没有现金价值，也不能在账号之间转让。
          {cn ? (
            <>
              充值能否退款，见
              <RefundPolicyLink locale="zh" />。
            </>
          ) : (
            <>
              未消费的积分可按
              <RefundPolicyLink locale="zh" />
              退款；已消费的不退，因为对应的成本已经实际发生。
            </>
          )}
        </p>
      </Section>

      <Section heading={numbered('退款')}>
        <p>
          详见
          <RefundPolicyLink locale="zh" />
          ，它是本协议的组成部分。简而言之：
          {cn
            ? '充值积分一般不予退款。订单在成功支付后 7 × 24 小时内申请，且从付款成功起到管理员处理申请为止，你账户的充值积分池没有发生过任何消费扣减的，可全额退款。重复扣款、扣款金额错误或服务故障导致你无法正常使用积分的，经管理员判定可全额退款，不受时间和消耗限制。如果运营者停止服务，你可以申请退还未使用的已付费充值积分。'
            : `首次订阅扣费可在 ${LEGAL.subscriptionRefundDays} 天内全额退款，未消费的积分可随时退款。`}
        </p>
      </Section>

      <Section heading={numbered('关于准确性 —— 请务必读这一条')}>
        <p>
          释义、译文和解释由词典和 AI 语言模型产生。它们
          <Term>经常有用，也时而出错</Term>。一段 AI
          译文可以读起来流畅、笃定，同时仍然曲解了原文。词典来源与许可见
          <a
            href={legalHref('/data-sources', 'zh')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            数据来源
          </a>
          页。
        </p>
        <p>
          {L.siteName} 是一个学习辅助工具。
          <Term>请不要在出错会造成后果的场合依赖它的输出</Term> ——
          法律文书、医疗信息、合同、安全须知，或任何专业或官方翻译。
          那些场合请找有资质的人工译者。
        </p>
      </Section>

      <Section heading={numbered('你阅读的内容')}>
        <p>
          {L.siteName} 工作在他人发布的网页上。我们不拥有、不控制、不背书、
          也不对那些内容负责。你对这些内容的使用，仍受发布该内容的网站自身条款约束。
        </p>
        <p>
          你粘贴进阅读器的文本仍然属于你。你只授权我们存储它、向你展示它，
          以及为提供你使用的功能而处理它。7 天后我们会自动删除。
        </p>
        <p>
          你保存的页面只是一个链接：我们存它的网址和标题，不存正文。
          能不能重新打开，取决于原网站是否仍然提供这个页面。
          你可以随时删除任何一个收藏；删除账号时，你的收藏会一并删除。
        </p>
      </Section>

      <Section heading={numbered('我们的知识产权')}>
        <p>
          软件、网站、{L.siteName} 这个名称及其品牌标识归 {L.operator} 所有。
          本协议不向你转让其中任何一项。在你的账号状态正常期间，
          你获得的是一项个人的、非排他的、不可转让的使用权。
        </p>
      </Section>

      <Section heading={numbered('可用性')}>
        <p>
          我们会尽力保持 {L.siteName} 正常运行，但不承诺它不中断或无差错。
          我们可能因维护而暂停服务，也依赖可能自身发生故障的第三方服务商。
          {cn
            ? '因服务故障造成的损失，见退款政策。'
            : '付费期间的长时间停机以补发积分的方式补偿，见退款政策。'}
        </p>
      </Section>

      <Section heading={numbered('责任限制 —— 请务必读这一条')}>
        <p>
          <Term>
            在法律允许的范围内，{L.operator}{' '}
            不对间接损失或后果性损失、利润损失、数据丢失，或因你依赖某条释义或译文而产生的损失承担责任。
          </Term>{' '}
          就任何一项主张，我们对你的赔偿责任总额，以该主张发生前十二个月内
          你实际向我们支付的金额为限。
        </p>
        <p>
          本条不限制依法不得限制的责任 —— 包括因故意或重大过失造成的责任、
          造成人身损害的责任，以及你作为消费者依法享有的权利。
        </p>
      </Section>

      <Section heading={numbered('协议的终止')}>
        {cn ? (
          <>
            <p>
              你可以随时在设置页自行注销账号。若账号违反本协议，我们可能关闭或暂停账号。这不影响你依法享有的权利。
            </p>
            <p>
              如果运营者停止服务，我们会提前公告，你可以按
              <RefundPolicyLink locale="zh" />
              申请退还未使用的已付费充值积分。
            </p>
          </>
        ) : (
          <p>
            你可以随时写信到 {L.contactEmail} 注销账号。
            若账号违反本协议，或我们停止运营本服务，我们可能关闭或暂停账号 ——
            属于后者时，我们会提前通知，并退还你已付费用中未使用的部分。
          </p>
        )}
      </Section>

      <Section heading={numbered('适用法律')}>
        {cn ? (
          <>
            <p>本协议适用中华人民共和国大陆法律，运营者在此注册。</p>
            <p>
              如果你是消费者，本条不剥夺法律赋予你的强制性消费者保护规定所给予的保护，
              也不限制你向消费者保护机构投诉的权利。
            </p>
          </>
        ) : (
          <>
            <p>本协议适用{LEGAL.jurisdictionZh}法律，运营者常居于此。</p>
            <p>
              如果你是消费者，本条不剥夺你依据自身常居地强制性规定所享有的保护，
              也不限制你向当地消费者保护机构投诉的权利。
            </p>
          </>
        )}
      </Section>

      <Section heading={numbered('变更')}>
        <p>
          我们可能更新本协议。
          {cn
            ? `我们会在本页发布修订后的协议及其生效日期。此后继续使用 ${L.siteName} 即表示你接受新条款；若你不接受，可以注销账号。这不影响你依法享有的权利。`
            : `我们会更改顶部的日期；对你有实质影响的变更，会在生效前通过邮件通知你。此后继续使用 ${L.siteName} 即表示你接受新条款；若你不接受，可以注销账号，我们会退还当前周期中未使用的部分。`}
        </p>
      </Section>

      <Section heading={numbered('联系方式')}>
        <p>
          {L.siteName} 由 <Term>{L.operator}</Term> 运营
          {cn
            ? '。'
            : `，${LEGAL.operatorRoleZh}，常居${LEGAL.jurisdictionZh}。`}
        </p>
        <p>
          <Term>{L.contactEmail}</Term>
        </p>
      </Section>
    </LegalPage>
  )
}
