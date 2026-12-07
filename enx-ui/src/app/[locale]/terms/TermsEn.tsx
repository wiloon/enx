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

// Terms of Service (LAUNCH-CHECKLIST §6.2). Required by Stripe for a
// merchant account, and referenced from the Chrome Web Store listing.
//
// ⚠️ Drafted, not legal advice. The two clauses most worth a lawyer's eye
// are the limitation of liability and the governing-law clause: both are
// jurisdiction-specific and both are the ones that matter if anything ever
// goes wrong.
//
// The China edition (EDITION=cn) reuses the shared sections and swaps the
// ones that differ (#1425). Headings are numbered in display order, so the
// cn sequence runs 1-14 without §4 Subscriptions.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `Terms of Service — ${siteName}`,
    description: `The terms you agree to when you use ${siteName}.`,
  }
}

export default function TermsPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  const numbered = sectionNumberer()

  return (
    <LegalPage
      title="Terms of Service"
      intro={`These terms are the agreement between you and ${L.operator}, ${cn ? 'which runs' : 'the individual who runs'} ${L.siteName}. Using the service means you accept them.`}
      locale="en"
      enHref="/terms"
      chineseGoverns
    >
      <Section heading={numbered('The service')}>
        <p>
          {L.siteName} is a browser extension and website that helps you read
          English: it highlights words worth learning, looks up definitions,
          translates sentences you select, and keeps a vocabulary list and
          reading statistics for you.
        </p>
        <p>
          {cn ? (
            <>
              It is run by <Term>{L.operator}</Term>.
            </>
          ) : (
            <>
              It is run by <Term>one person</Term>, {LEGAL.operatorRole}, not by
              a company.
            </>
          )}{' '}
          Support is answered by the operator, which means replies come when
          they come — see the response time in the{' '}
          <RefundPolicyLink locale="en" /> for the commitment that is actually
          made.
        </p>
        <p>
          {cn ? (
            <>
              We may change, add or remove features. Any refund that applies
              when a feature changes is set out in the{' '}
              <RefundPolicyLink locale="en" />.
            </>
          ) : (
            'We may change, add or remove features. If we discontinue a paid feature you are currently paying for, we will refund the unused portion.'
          )}
        </p>
      </Section>

      <Section heading={numbered('Your account')}>
        <p>
          You need an account to use {L.siteName}. You are responsible for
          keeping access to it secure, and for what happens under it. Tell us at{' '}
          {L.contactEmail} if you believe someone else has access.
        </p>
        <p>
          One account is for one person. Sharing credentials, or using one
          account to serve multiple users, is not permitted.
        </p>
      </Section>

      <Section heading={numbered('Acceptable use')}>
        <p>You agree not to:</p>
        <List
          items={[
            'Use the service to break the law, or to infringe someone else’s rights',
            'Resell, redistribute or repackage the definitions, translations or other output as your own service',
            'Automate access in a way that goes beyond ordinary reading — scripted bulk translation, scraping our API, or running the extension against content programmatically',
            'Try to bypass usage limits, quotas or billing',
            'Interfere with the service, or attempt to access other users’ data',
          ]}
        />
        <p>
          We may suspend or close an account that does any of these. Where the
          breach is not deliberate, we will tell you first and give you a chance
          to stop.
        </p>
      </Section>

      {!cn && (
        <Section heading={numbered('Subscriptions')}>
          <p>
            Paid plans are billed in advance and{' '}
            <Term>renew automatically</Term> at the end of each period until you
            cancel. You can cancel at any time from the Billing page; cancelling
            stops the next renewal and leaves your access running until the end
            of the period you have already paid for.
          </p>
          <p>
            Prices are shown at checkout. If we change a price, the change
            applies from your next renewal and we will tell you in advance.
          </p>
        </Section>
      )}

      <Section heading={numbered('Credits')}>
        <p>
          AI features — sentence translation, in-context explanation and
          rephrasing — consume <Term>credits</Term>.{' '}
          {cn
            ? 'Credits come from top-ups, which you buy separately.'
            : 'Credits come with a subscription and can also be bought separately.'}{' '}
          They are consumed as you use those features, at the rates shown in the
          app.
        </p>
        <p>
          Credits have no cash value outside the service and cannot be
          transferred between accounts.{' '}
          {cn ? (
            <>
              Whether a top-up can be refunded is set out in our{' '}
              <RefundPolicyLink locale="en" />.
            </>
          ) : (
            <>
              Unused credits are refundable under our{' '}
              <RefundPolicyLink locale="en" />; consumed credits are not,
              because the underlying cost has already been incurred.
            </>
          )}
        </p>
      </Section>

      <Section heading={numbered('Refunds')}>
        <p>
          See the <RefundPolicyLink locale="en" />, which forms part of these
          terms. In short:{' '}
          {cn
            ? 'top-up credits are generally not refundable. An order can be refunded in full if you ask within 7 × 24 hours of successful payment and your account’s top-up credit pool has had no spending deducted from the moment the payment succeeded until an administrator handles your request. A duplicate charge, an incorrect charge amount or a service failure that prevents normal use of your credits can be refunded in full, as an administrator determines, whatever the time elapsed or the credits spent. And if the operator stops the service you can request a refund of your unused paid top-up credits.'
            : `a first subscription charge can be refunded in full within ${LEGAL.subscriptionRefundDays} days, and unused credits can be refunded at any time.`}
        </p>
      </Section>

      <Section heading={numbered('Accuracy — please read this one')}>
        <p>
          Definitions, translations and explanations are produced by
          dictionaries and by AI language models. They are{' '}
          <Term>frequently useful and sometimes wrong</Term>. An AI translation
          can be fluent and confident and still misrepresent the original. The{' '}
          <a
            href={legalHref('/data-sources', 'en')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            Data sources
          </a>{' '}
          page names the dictionaries and how they are licensed.
        </p>
        <p>
          {L.siteName} is a learning aid. Do not rely on its output for anything
          where an error matters — legal documents, medical information,
          contracts, safety instructions, or any professional or official
          translation. For those, use a qualified human translator.
        </p>
      </Section>

      <Section heading={numbered('Content you read')}>
        <p>
          {L.siteName} works on web pages published by other people. We do not
          own, control, endorse or take responsibility for that content. Your
          use of it remains subject to whatever terms the site that published it
          sets.
        </p>
        <p>
          Text you paste into the Reader remains yours. You give us permission
          only to store and display it back to you, and to process it to provide
          the features you use. We delete it after 7 days automatically.
        </p>
        <p>
          A page you save is kept as a link: its address and title, not its
          text. Reopening it depends on the original site still serving that
          page. You can delete a saved page at any time, and your saved pages
          are deleted with your account.
        </p>
      </Section>

      <Section heading={numbered('Our intellectual property')}>
        <p>
          The software, the site, the name {L.siteName} and its branding belong
          to {L.operator}. Nothing in these terms transfers any of that to you.
          You get a personal, non-exclusive, non-transferable right to use the
          service while your account is in good standing.
        </p>
      </Section>

      <Section heading={numbered('Availability')}>
        <p>
          We aim to keep {L.siteName} running, but we do not promise it will be
          uninterrupted or error-free. We may take it down for maintenance, and
          depend on third-party providers who may have outages of their own.
          {cn ? (
            <>
              If a service failure causes you loss, see the{' '}
              <RefundPolicyLink locale="en" />.
            </>
          ) : (
            <>
              Extended paid downtime is made up in credits under the{' '}
              <RefundPolicyLink locale="en" />.
            </>
          )}
        </p>
      </Section>

      <Section heading={numbered('Limitation of liability')}>
        <p>
          To the extent the law allows, {L.operator} is not liable for indirect
          or consequential loss, lost profits, lost data, or losses arising from
          your reliance on a definition or translation. Our total liability to
          you for any claim is limited to what you paid us in the twelve months
          before the claim arose.
        </p>
        <p>
          Nothing here limits liability that cannot be limited by law —
          including, where it applies to you, your rights as a consumer.
        </p>
      </Section>

      <Section heading={numbered('Ending the agreement')}>
        {cn ? (
          <>
            <p>
              You can delete your account yourself on the Settings page at any
              time. We may close or suspend an account that breaches these
              terms. This does not affect any of the rights you have by law.
            </p>
            <p>
              If we stop the service, we will announce it in advance, and you
              can request a refund of your unused paid top-up credits as set out
              in the <RefundPolicyLink locale="en" />.
            </p>
          </>
        ) : (
          <p>
            You can close your account at any time by writing to{' '}
            {L.contactEmail}. We may close or suspend an account that breaches
            these terms, or if we stop operating the service — in which case we
            will give notice and refund the unused portion of anything you have
            paid.
          </p>
        )}
      </Section>

      <Section heading={numbered('Governing law')}>
        {cn ? (
          <>
            <p>
              These terms are governed by the laws of mainland China (the
              People&apos;s Republic of China), where the operator is
              registered.
            </p>
            <p>
              If you are a consumer, this does not deprive you of the mandatory
              consumer protections the law gives you, and it does not limit any
              right you have to bring a complaint to a consumer protection
              authority. Ordinary rules on jurisdiction apply.
            </p>
          </>
        ) : (
          <>
            <p>
              These terms are governed by the laws of {LEGAL.jurisdiction},
              where the operator lives.
            </p>
            <p>
              If you are a consumer, this does not deprive you of the protection
              of mandatory rules in your own country of residence, and it does
              not limit any right you have to bring a complaint to a consumer
              protection authority where you live.
            </p>
          </>
        )}
      </Section>

      <Section heading={numbered('Changes')}>
        <p>
          We may update these terms.{' '}
          {cn
            ? 'We will publish the revised terms on this page with its effective date. Continuing to use ' +
              L.siteName +
              ' after that means you accept the new terms; if you do not, you can delete your account. This does not affect any of the rights you have by law.'
            : `We will change the date at the top and, for a material change, tell you by email before it takes effect. Continuing to use ${L.siteName} after that means you accept the new terms; if you do not, close your account and we will refund the unused portion of your current period.`}
        </p>
      </Section>

      <Section heading={numbered('Contact')}>
        <p>
          {L.siteName} is operated by <Term>{L.operator}</Term>
          {cn ? (
            '.'
          ) : (
            <>
              , {LEGAL.operatorRole} in {LEGAL.jurisdiction}.
            </>
          )}
        </p>
        <p>
          <Term>{L.contactEmail}</Term>
        </p>
      </Section>
    </LegalPage>
  )
}
