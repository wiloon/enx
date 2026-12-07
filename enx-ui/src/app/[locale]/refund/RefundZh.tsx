import type { Metadata } from 'next'
import {
  LegalPage,
  Section,
  Term,
  legalHref,
} from '@/components/site/LegalPage'
import { LEGAL, editionLegal } from '@/lib/legal'

// 退款政策（中文版）。LAUNCH-CHECKLIST §6.2b。
//
// 退款规则写在收费之前才有约束力 —— 这一页存在的意义就在于规则先于投诉存在。
// 与 /refund 逐节对应。
//
// China edition (EDITION=cn): the Chinese text governs. The top-up refund
// rules are in CnCredits (ADR-104 Decision 7, amended by ADR-114) and match
// CnCredits in RefundEn one for one.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `退款政策 — ${siteName}`,
    description: `${siteName} 在什么情况下退钱，以及怎么申请。`,
  }
}

function CnCredits() {
  return (
    <>
      <p>
        <Term>充值积分一般不予退款。</Term>
        你通过充值购买的积分，以及已经消费掉的积分，除下列情形外不予退款。
      </p>
      <p>
        <Term>7 × 24 小时内全额退款。</Term>
        如果你在订单成功支付后 7 × 24
        小时内申请，且从该笔支付起直到管理员处理你的申请，你账户的充值积分池没有发生过消耗扣减，该订单可全额退款。只有消耗才算数：赠送、后续购买和退款扣回不算消耗。我们会冲回该订单发放的积分。
      </p>
      <p>
        <Term>计费错误与服务故障。</Term>
        重复扣款、扣款金额错误或服务故障导致你无法正常使用积分的，经管理员判定可全额退还该订单，不受时间和消耗限制。我们会冲回该订单发放的积分，即使余额因此变为负数。无需退款时，我们也可以改以积分补偿。
      </p>
      <p>
        <Term>如果我们停止服务。</Term>
        我们会提前公告，你可以申请退还未使用的已付费充值积分。可退还的积分为充值积分池余额与你的已付费充值订单累计发放积分两者中的较小值。这些积分从最新订单到最早订单依次分配，不超过每笔订单的原始发放量；每一份分配按订单实际支付的每积分单价，经该订单的原支付渠道退还。这是唯一的部分退款情形。
      </p>
    </>
  )
}

export default function RefundPolicyZhPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  return (
    <LegalPage
      locale="zh"
      enHref="/refund"
      title="退款政策"
      intro={
        cn
          ? `本页说明 ${L.siteName} 在什么情况下退还充值款，以及怎么申请。规则事先写下来，方便你据此要求我们。`
          : `如果 ${L.siteName} 不合你用，我们宁可把钱退给你，也不愿留着。以下是规则，事先写下来，方便你据此要求我们。`
      }
      chineseGoverns
    >
      {!cn && (
        <Section heading="订阅">
          <p>
            <Term>新订阅的首次扣费</Term>可在{' '}
            <Term>{LEGAL.subscriptionRefundDays} 天内</Term>全额退款，不限理由。
            你不需要解释，我们也不会要求你举证。
          </p>
          <p>
            超过这个窗口后，已经开始的订阅周期不退款，但你可以随时取消以停止下一次续订。
            取消后你的访问权限保留到已付费周期结束 ——
            你从不会损失已经付过钱的时间。
          </p>
          <p>
            <Term>你没预料到的续费。</Term>
            如果你本打算取消却被续费扣款，且该周期内你并未使用服务，
            写信给我们，我们会在窗口之外退款，且不需要你据理力争。
          </p>
          <p>
            <Term>长时间停机。</Term>
            如果 {L.siteName} 在你已付费的周期内有相当一部分时间不可用，
            我们会给你的账户补发积分作为补偿。
          </p>
          <p>
            订阅扣款一经退款，该订阅随即结束。所以停机以积分补偿：你的订阅得以保留。
          </p>
        </Section>
      )}

      <Section heading="积分">
        {cn ? (
          <CnCredits />
        ) : (
          <>
            <p>
              <Term>未消费的积分可随时退款</Term>，按你购买时的价格。
              提出申请，我们就退还你尚未花掉的余额。
            </p>
            <p>
              <Term>已经消费掉的积分不予退款。</Term>
              每一分都对应一次已经发生、并已在当时向我们计费的 AI 调用，
              没有什么可退回的了。你随时可以在账单页看到积分花在了哪里。
            </p>
            <p>
              如果因为 {L.siteName}{' '}
              系统的问题（程序缺陷、重复调用等）误扣了积分，我们会补发积分作为补偿，和长时间停机一样。那不是退款问题，告诉我们就行。
            </p>
          </>
        )}
      </Section>

      <Section heading="你作为消费者的法定权利">
        <p>
          依据你所在地的法律，你可能享有在一定期限内取消数字服务购买的法定权利。
          本政策不取代该权利，本页也没有任何内容剥夺它。
          <Term>你所在地的法律给你的保护高于本页时，以法律为准。</Term>
        </p>
      </Section>

      <Section heading="怎么申请">
        {cn ? (
          <>
            <p>
              反馈系统对你的账号提供退款申请时，在反馈系统里提交退款申请（类型{' '}
              <code>refund_request</code>
              ），附上订单号和理由，由管理员处理。未提供时，请写信到{' '}
              <Term>{L.contactEmail}</Term>，附上订单号和理由。
            </p>
            <p>
              通过审核的退款，经每笔受影响订单的原支付渠道退回。我们会在{' '}
              <Term>{LEGAL.refundResponseDays} 个工作日</Term>
              内回复；之后多久到账取决于该支付渠道。
            </p>
          </>
        ) : (
          <>
            <p>
              用你账号上的邮箱地址写信到 <Term>{L.contactEmail}</Term>，
              告诉我们你希望退哪一笔。不需要填表，也不需要给理由。
            </p>
            <p>
              我们会在 <Term>{LEGAL.refundResponseDays} 个工作日</Term>内回复。
              通过审核的退款经 Stripe 原路退回原支付方式；
              之后多久到账取决于你的发卡行，通常是 5–10 个工作日。
            </p>
          </>
        )}
      </Section>

      <Section heading={cn ? '争议处理' : '拒付（Chargeback）'}>
        {cn ? (
          <p>
            如果你不同意我们对申请的处理，请先写信给我们。你也可以通过所用支付平台的投诉流程：支付宝付款走支付宝的投诉流程，微信支付付款走微信支付的投诉流程。两种渠道的投诉，平台都会转交给我们（商户）处理。
          </p>
        ) : (
          <p>
            如果你的账单上有看起来不对的地方，请先写信给我们，
            不要直接向银行发起拒付 —— 我们几乎总能更快地解决，
            而拒付会在银行调查期间自动冻结账号。
          </p>
        )}
      </Section>

      <Section heading="滥用">
        <p>
          若账号违反了
          <a
            href={legalHref('/terms', 'zh')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            用户协议
          </a>
          ，或其行为模式明显是在试图免费使用服务 ——{' '}
          {cn ? '反复充值、消耗积分、再申请退款' : '反复订阅、消耗积分、再退款'}
          —— 我们可能拒绝退款。这一条不是针对任何改变主意的人；
          它针对的是那种一看就知道的情况。
          {cn && '它不限制上述规则给你的退款，也不影响你的法定权利。'}
        </p>
      </Section>

      <Section heading="联系方式">
        <p>
          {L.siteName} 由 <Term>{L.operator}</Term> 运营 —{' '}
          <Term>{L.contactEmail}</Term>
        </p>
      </Section>
    </LegalPage>
  )
}
