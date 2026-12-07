import type { Metadata } from 'next'
import {
  LegalPage,
  Section,
  Term,
  legalHref,
} from '@/components/site/LegalPage'
import { LEGAL, editionLegal } from '@/lib/legal'

// Refund Policy (LAUNCH-CHECKLIST §6.2). Stripe expects a merchant to
// publish one, and an unpublished refund rule is very hard to enforce in a
// dispute — the point of this page is that the rule existed *before* the
// charge, not after the complaint.
//
// The stance here is the one chosen on 2026-09-17: a no-questions window on
// a first subscription charge, unused credits always refundable, consumed
// credits not. The split matters — a subscription is access we can simply
// stop providing, whereas a consumed credit has already bought an AI call
// that was paid for at the time.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `Refund Policy — ${siteName}`,
    description: `When ${siteName} gives your money back, and how to ask.`,
  }
}

// The China edition's top-up refund rules (ADR-104 Decision 7 as amended by
// ADR-114 Decisions 1-4). Mirrored in RefundZh.
function CnCredits() {
  return (
    <>
      <p>
        <Term>Top-up credits are generally not refundable.</Term> Credits you
        have bought with a top-up, and credits you have already spent, are not
        refunded unless one of the cases below applies.
      </p>
      <p>
        <Term>Full refund within 7 × 24 hours.</Term> An order qualifies for a
        full refund if you ask within 7 × 24 hours of successful payment and
        nothing is deducted from your account’s top-up pool from that payment
        until an administrator handles your request. Only spending counts:
        credit grants, later purchases and refund clawbacks are not spending. We
        reverse the credits that order granted.
      </p>
      <p>
        <Term>Billing errors and service failures.</Term> A duplicate charge, an
        incorrect charge amount or a service failure that prevents you from
        using your credits normally qualifies for a full refund of the order, as
        an administrator determines, whatever the time elapsed or the credits
        spent. We reverse the order’s credits even if your balance becomes
        negative. Where a refund is not necessary, we may compensate you with
        credits instead.
      </p>
      <p>
        <Term>If we stop the service.</Term> We will announce it in advance, and
        you can request a refund of your unused paid top-up credits. The
        refundable credits are the lesser of your top-up pool balance and the
        total credits issued by your paid top-up orders. We allocate them from
        your newest order to your oldest, capped at each order’s original grant,
        and refund each allocation through that order’s original payment channel
        at the actual price you paid per credit. This is the only case in which
        an order is refunded in part.
      </p>
    </>
  )
}

export default function RefundPolicyPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  return (
    <LegalPage
      title="Refund Policy"
      intro={
        cn
          ? `This page explains when ${L.siteName} refunds a top-up, and how to ask. The rules are written down in advance so you can hold us to them.`
          : `If ${L.siteName} isn't working out for you, we would rather give you your money back than keep it. Here are the rules, written down in advance so you can hold us to them.`
      }
      locale="en"
      enHref="/refund"
      chineseGoverns
    >
      {!cn && (
        <Section heading="Subscriptions">
          <p>
            Your <Term>first charge on a new subscription</Term> can be refunded
            in full within <Term>{LEGAL.subscriptionRefundDays} days</Term>, for
            any reason. You do not have to explain, and we will not ask you to
            justify it.
          </p>
          <p>
            After that window, a subscription period that has started is not
            refunded, but you can cancel at any time to stop the next renewal.
            Cancelling leaves your access running until the end of the period
            you have already paid for — you never lose time you paid for.
          </p>
          <p>
            <Term>A renewal you did not expect.</Term> If you were charged for a
            renewal you meant to cancel and you have not used the service in
            that period, write to us and we will refund it, outside the window
            and without you having to argue for it.
          </p>
          <p>
            <Term>Extended downtime.</Term> If {L.siteName} is unavailable for a
            significant part of a period you paid for, we will add credits to
            your account to make up for it.
          </p>
          <p>
            Refunding a subscription charge also ends that subscription,
            straight away. That is why downtime is made up in credits: you keep
            your subscription.
          </p>
        </Section>
      )}

      <Section heading="Credits">
        {cn ? (
          <CnCredits />
        ) : (
          <>
            <p>
              <Term>Unused credits can be refunded at any time</Term>, at the
              price you paid for them. Ask and we will refund the balance you
              have not spent.
            </p>
            <p>
              <Term>Credits you have already spent are not refundable.</Term>{' '}
              Each one paid for an AI call that was made and charged to us at
              the time, so there is nothing left to return. You can always see
              where your credits went on the Billing page.
            </p>
            <p>
              If credits are wrongly deducted because of a problem on{' '}
              {L.siteName}
              &rsquo;s side — a bug or a duplicate call, for example — we will
              give you the credits back as compensation, the same way we make up
              for downtime. That is not a refund question; just tell us.
            </p>
          </>
        )}
      </Section>

      <Section heading="Your rights as a consumer">
        <p>
          Depending on where you live, you may have a statutory right to cancel
          a purchase of digital services within a set period. This policy does
          not replace that right, and nothing here takes it away. Where your
          local law gives you more than this page does, your local law wins.
        </p>
      </Section>

      <Section heading="How to ask">
        {cn ? (
          <>
            <p>
              When refund requests are available in the feedback system for your
              account, submit one there (type <code>refund_request</code>) with
              the order number and the reason. An administrator handles the
              request. If they are not available, email{' '}
              <Term>{L.contactEmail}</Term> with the order number and the
              reason.
            </p>
            <p>
              Approved refunds go back through the original payment channel of
              each affected order, and we reply within{' '}
              <Term>{LEGAL.refundResponseDays} business days</Term>. How long
              the money then takes to appear depends on that channel.
            </p>
          </>
        ) : (
          <>
            <p>
              Email <Term>{L.contactEmail}</Term> from the address on your
              account, and tell us what you would like refunded. You do not need
              a form or a reason.
            </p>
            <p>
              We will reply within{' '}
              <Term>{LEGAL.refundResponseDays} business days</Term>. Approved
              refunds go back to the original payment method through Stripe; how
              long it then takes to appear is up to your bank, usually 5–10
              business days.
            </p>
          </>
        )}
      </Section>

      <Section heading={cn ? 'Disputes' : 'Chargebacks'}>
        {cn ? (
          <p>
            If you disagree with how we handled a request, write to us first.
            You can also use the complaint process of the payment platform you
            paid with: Alipay’s complaint process for an Alipay payment, and
            WeChat Pay’s complaint process for a WeChat Pay payment. In both
            cases the platform forwards your complaint to us, as the merchant,
            to handle.
          </p>
        ) : (
          <p>
            If something looks wrong on your statement, please write to us
            before disputing the charge with your bank — we can almost always
            sort it out faster, and a chargeback automatically suspends the
            account while the bank investigates.
          </p>
        )}
      </Section>

      <Section heading="Abuse">
        <p>
          We may decline a refund where the account has breached the{' '}
          <a
            href={legalHref('/terms', 'en')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            Terms of Service
          </a>
          , or where the pattern is plainly an attempt to use the service for
          free —{' '}
          {cn
            ? 'repeatedly topping up, spending the credits and requesting refunds'
            : 'repeatedly subscribing, consuming credits, and refunding'}
          . This is not aimed at anyone changing their mind; it is aimed at the
          case that is obvious when you see it.
          {cn &&
            ' It does not limit a refund the rules above give you, or your statutory rights.'}
        </p>
      </Section>

      <Section heading="Contact">
        <p>
          {L.siteName} is operated by <Term>{L.operator}</Term> —{' '}
          <Term>{L.contactEmail}</Term>
        </p>
      </Section>
    </LegalPage>
  )
}
