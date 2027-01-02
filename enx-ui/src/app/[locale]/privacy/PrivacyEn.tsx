import type { Metadata } from 'next'
import { AppDestinations, FeedbackControls } from '../../../../messages/en.json'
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

// Privacy Policy (LAUNCH-CHECKLIST §6.2). Required independently by the
// Chrome Web Store (an extension that handles personal data must link one)
// and by the payment processor.
//
// ⚠️ This is a drafted policy, not legal advice, and it is only true as long
// as it matches the code. Every claim below was written against a specific
// table or call site; if one of those changes, this page is the diff that
// has to change with it. The load-bearing ones:
//   - "we never store the address or title of a page"  -> stats/daily.go,
//     which has no such column, and ADR-028 Decision 10
//   - ...except a page you save                         -> enx-api
//     savedpage/ (saved_pages: url, title, host, created_at), ADR-032
//   - lookup events: time and offset, no word or page,  -> enx-api
//     at most 100 days                                     lookup_events,
//     config stats.lookup-events.retention-days (capped at 100), ADR-059
//   - the sub-processor list                           -> lib/legal.ts
//   - the AI provider named                            -> the deployment's
//     SENTENCE_TRANSLATE_PROVIDER
//   - what account deletion removes and keeps          -> enx-api
//     repo/account.go personalTables, trial_grants, ADR-062
//   - feedback: linked to the account, no expiry        -> enx-api
//     feedback/ (feedback table), ADR-076
//   - article-choice sharing: fields, default off       -> enx-chrome
//     lib/articleChoiceShare.ts, config/preferences.ts, ADR-073
//   - without an account: the device identifier kept    -> enx-api
//     only as a hash, at most 2 days                      anonymous_device_usage
//     (utils/sqlitex/stats_models.go), ADR-095
//   - without an account: the IP is not written to our  -> enx-api
//     database or logs                                     dictionary/anonymous.go
//     (counted in memory only), ADR-095
//
// The China edition (EDITION=cn, #1425) reuses every shared section and
// prints the edition's values from editionLegal(); only the sections that
// differ branch on `cn`.

export function legalMetadata(): Metadata {
  const { siteName } = editionLegal()
  return {
    title: `Privacy Policy — ${siteName}`,
    description: `How ${siteName} handles your data: what is collected, what is deliberately not collected, and who else receives it.`,
  }
}

export default function PrivacyPolicyPage() {
  const L = editionLegal()
  const cn = L.edition === 'cn'
  const name = L.siteName

  const storedRows: string[][] = [
    cn
      ? [
          'Your WeChat unionid and account identifier',
          'To sign you in to your account',
          'As long as your account exists',
        ]
      : [
          'Email address and account identifier',
          'To sign you in and to contact you about your account',
          'As long as your account exists',
        ],
    [
      'The words you look up, how many times, and whether you have marked each one as known',
      'This is your vocabulary list and review schedule',
      'As long as your account exists',
    ],
    [
      'Text you paste into the Reader',
      'So you can come back to it',
      '7 days, then deleted automatically (most recent 50 documents)',
    ],
    [
      'The address and title of each page you save, and when you saved it',
      `Your saved list on ${L.websiteDomain}, so you can come back to a page on any device`,
      'Until you delete it (at most 1,000 pages)',
    ],
    [
      'Daily totals: words read, articles read, words looked up',
      'The charts on your Reading Stats page',
      'As long as your account exists',
    ],
    [
      'Lookup events: the time and time zone of each word lookup — never which word, and never on which page',
      `The lookup counts on your Reading Stats page, and counting how many people use ${name} each day`,
      'At most 100 days, then deleted automatically; only the daily lookup counts remain',
    ],
    [
      'Daily lookup usage: one count per day of how much of your daily lookup limit you used and how much was refused — never which words, and never on which page',
      'To enforce your daily lookup limit, and to see how often people reach it',
      'At most 100 days, then deleted automatically',
    ],
    [
      'Anonymous lookup usage: when you look words up without an account, a hash of the random identifier the extension generated and a count of that day’s lookups — never which words, never on which page, and never your IP address',
      'To enforce the daily limit for lookups without an account',
      'At most 2 days, then deleted automatically',
    ],
    [
      `Feedback you send us: what you write with "Send feedback" in the extension popup or "${FeedbackControls.accountMenu}" in the website account menu, a page ${name} could not read when you press "Send report", or, when you report a definition problem, the word, its definition source and language, and the definition you saw. With it: the page address (cleaned, and shown to you to edit or clear before sending), what went wrong, the app version, your browser's name and major version, and, from the extension, whether learning mode was on, which site adapter read the page and whether you picked the article yourself. If you turned on sharing of article choices, each choice you confirm: its cleaned page address, the article's selector, what automatic detection found and the extension version`,
      'So we can find and fix problems',
      'Not deleted automatically; deleted when you delete your account',
    ],
    cn
      ? [
          'Credit balance, top-up order records, and a record of each AI call (which feature, how much it cost)',
          'Billing, and showing you where your credits went',
          'As long as your account exists, plus any period required for tax and accounting records',
        ]
      : [
          'Subscription status, credit balance, and a record of each AI call (which feature, how much it cost)',
          'Billing, and showing you where your credits went',
          'As long as your account exists, plus any period required for tax and accounting records',
        ],
    ...(cn
      ? []
      : [
          [
            'Error reports from the website and the extension, sent to Sentry when something breaks: the error type and stack-trace positions, the app version, your browser’s name and version, the address of the page where it happened (cleaned: origin and path only, with the query, fragment and login details removed, and path segments that look like tokens, email addresses or IDs replaced) and your user ID when the app has one. Never the error message text, the page’s text, its title, text you select, the words or sentences you look up, screenshots, your email address or your IP address',
            'To find and fix bugs',
            "Per Sentry's retention period",
          ],
        ]),
  ]

  return (
    <LegalPage
      title="Privacy Policy"
      intro={`${name} is a reading tool, which means it sees what you read. This page explains exactly how much of that we keep — and how much we deliberately throw away.`}
      locale="en"
      chineseGoverns
      lastUpdated={LEGAL.privacyPolicyDate}
    >
      <Section heading="Who we are">
        {cn ? (
          <>
            <p>
              {name} is built and run by <Term>{L.operator}</Term>, a company
              registered in mainland China. When this page says
              &ldquo;we&rdquo;, it means that company.
            </p>
            <p>
              Your data is handled by the operator and the providers listed
              below, and nobody else. For anything in this policy, including a
              request to delete your data, write to{' '}
              <Term>{L.privacyEmail}</Term>.
            </p>
          </>
        ) : (
          <>
            <p>
              {name} is built and run by <Term>{L.operator}</Term>,{' '}
              {LEGAL.operatorRole} based in {LEGAL.jurisdiction}. There is no
              company and no team — when this page says &ldquo;we&rdquo;, it
              means one person.
            </p>
            <p>
              That is worth knowing for a practical reason: your data is handled
              by one individual and the providers listed below, and nobody else.
              For anything in this policy, including a request to delete your
              data, write to <Term>{L.privacyEmail}</Term>.
            </p>
          </>
        )}
      </Section>

      <Section heading="The short version">
        <List
          items={[
            <>
              We store <Term>the words you look up</Term>, because that is the
              vocabulary list — it is the product.
            </>,
            <>
              We store <Term>daily totals</Term> of how much you read. We do not
              store <Term>which pages</Term> you read them on.
            </>,
            <>
              When you press <Term>Save</Term> on a page, we keep that
              page&rsquo;s address and title in your saved list, until you
              delete it.
            </>,
            cn ? (
              <>
                When you ask for a sentence translation, that sentence is sent
                directly to <Term>{L.ai.name}</Term>, which runs the model in{' '}
                {L.ai.location}. We do not keep a copy.
              </>
            ) : (
              <>
                When you ask for a sentence translation, that sentence is sent
                to an AI model run by <Term>{L.ai.name}</Term>, in{' '}
                {L.ai.location}. We do not keep a copy.
              </>
            ),
            <>
              We do not sell your data, and we do not use it for advertising.
            </>,
          ]}
        />
      </Section>

      <Section heading="What the extension does on the pages you visit">
        <p>
          The extension only acts on a page when <Term>you turn it on</Term> for
          that page, from the toolbar button or the right-click menu. It is not
          running in the background on every site you open.
        </p>
        <p>
          When you do turn it on, it reads the article text{' '}
          <Term>in your browser</Term> to find the English words on the page and
          underline the ones worth learning. That text is processed locally.
          What leaves your browser is limited to:
        </p>
        <List
          items={[
            <>
              with <Term>older versions</Term> of the extension only, the list
              of <Term>individual words</Term> on the page, so we can return
              your review status for each (not their definitions). Current
              versions send no page words: they download your{' '}
              <Term>review list</Term>, the words you have looked up and not yet
              marked as known;
            </>,
            <>
              a word you <Term>click</Term>, to look it up;
            </>,
            <>
              a sentence or phrase you <Term>select</Term> and ask to have
              translated;
            </>,
            <>
              the address and title of the page, only when you press{' '}
              <Term>Save</Term> to keep it in your saved list{cn ? '.' : ';'}
            </>,
            ...(cn
              ? []
              : [
                  <>
                    if something breaks, an <Term>error report</Term> to Sentry,
                    with the cleaned address of the page (see &ldquo;Who else
                    receives your data&rdquo; below).
                  </>,
                ]),
          ]}
        />
        <p>
          Installing the extension does not give it access to every website. It
          asks you for access <Term>one site at a time</Term>, and only when you
          choose to have {name} switch on automatically on that site; you can
          take that access back at any time in {L.browser}&rsquo;s extension
          settings. The full text of a page is never sent to our servers. Its
          address and title are never sent or stored either, unless you press
          &ldquo;Save&rdquo; to keep the page,
          {cn
            ? ' or send it to us as feedback: '
            : ' an error report to Sentry carries the cleaned address (never the title) when something breaks, or you send it to us as feedback: '}
          &ldquo;Send report&rdquo; on a page {name} could not read, or
          &ldquo;Send feedback&rdquo; in the extension popup or &ldquo;
          {FeedbackControls.accountMenu}&rdquo; in the website account menu, or
          &ldquo;Report a problem&rdquo; on a word&rsquo;s definition, where you
          see the cleaned address and can edit or clear it before sending, or
          share an article you chose by hand after agreeing to (see below).
        </p>
      </Section>

      <Section heading={`Using ${name} without an account`}>
        <p>
          You can click a word to see its dictionary definition without signing
          in. When you use {name} without an account we receive the word you
          click, a random device identifier generated by the extension, and your
          IP address. The identifier is random: it is not derived from your
          device, your browser or anything about you.
        </p>
        <p>
          We use the identifier and the IP address only to limit how many
          lookups can be made each day without an account. The identifier is
          stored only as a hash for at most 2 days. We do not store your IP
          address in our database or application logs, and our hosting providers
          may process it to deliver the request. The word you click is looked up
          and not stored, and nothing is added to a vocabulary list. Lookups
          without an account never use an AI provider.
        </p>
      </Section>

      <Section heading="What we store">
        {cn && (
          <p>
            Account, AI, top-up and refund features apply only where they are
            available in the deployment you use. Where sign-in is available, you
            sign in with{' '}
            <Term>WeChat sign-in through our self-hosted Logto</Term>. It gives
            us your WeChat unionid, a stable identifier for your WeChat account.
            WeChat sign-in gives us neither an email address nor a phone number,
            and we do not ask for either.
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-foreground">
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-medium">Data</th>
                <th className="py-2 pr-4 font-medium">Why</th>
                <th className="py-2 font-medium">Kept for</th>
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

      <Section heading="What we deliberately do not store">
        <p>
          The reading statistics are built from day-level totals only. Apart
          from the two exceptions described below, there is no column anywhere
          in our database for any of the following, so there is nothing to hand
          over, leak or subpoena:
        </p>
        <List
          items={[
            'The address (URL) of any page you read',
            'The domain or title of any page you read',
            'The text of any page you read',
            'The time of day you read anything — reading totals are per calendar day. The one finer record is the time of each word lookup, kept at most 100 days (see the table above)',
            'Your location, or any device fingerprint',
          ]}
        />
        <p>Both exceptions are pages you hand us yourself, one at a time.</p>
        <p>
          The first is a page you save. When you press &ldquo;Save&rdquo; in the
          extension, we keep that page&rsquo;s address and title, and when you
          saved it, in your saved list. Before it is stored, login details, the
          part after &ldquo;#&rdquo; and tracking parameters (such as{' '}
          <code>utm_source</code>) are removed from the address. We do not keep
          the page&rsquo;s text. Our app has no screen that lets anyone but you
          browse your saved list. You can change a saved link&rsquo;s title or
          delete it on the {AppDestinations.savedPages} page of{' '}
          {L.websiteDomain}, and it is kept until you delete it (or your account
          is deleted). Pages you only read, without pressing
          &ldquo;Save&rdquo;, are not recorded anywhere on our side
          {cn
            ? ''
            : ', except that an error report to Sentry can carry the cleaned address of the page where something broke'}
          : your browsing history is never uploaded.
        </p>
        <p>
          The second is feedback you send yourself. When {name} cannot process a
          page, the extension offers to send us that page&apos;s address. It
          shows you exactly what would be sent, and sends nothing unless you
          press &quot;Send report&quot;. The address is cut down to the site and
          path — no query string, no fragment, no login details — and parts of
          the path that look like personal identifiers, such as an email address
          or a long token, are replaced with a placeholder. We keep it together
          with the reason the page failed and the extension version. It is used
          only to find and fix problems — never for statistics or profiling.
        </p>
        <p>
          You can also write to us with &ldquo;Send feedback&rdquo; in the
          extension popup or &ldquo;{FeedbackControls.accountMenu}&rdquo; in the
          account menu on {L.websiteDomain}. We keep what you write and the
          address of the page you were on, cleaned the same way; the form shows
          that address before sending, and you can edit it or clear it. With it
          we keep the app version and your browser&rsquo;s name and major
          version, and, when you send from the extension, whether learning mode
          was on, which site adapter read the page and whether the article was
          found automatically or picked by you. We never send the page&rsquo;s
          text, its title or a screenshot.
        </p>
        <p>
          Feedback is linked to your account, so we can follow up with you and
          so a flood of it from one account can be limited. It is not deleted
          automatically, including after we have dealt with it; it is deleted
          when you delete your account.
        </p>
        <p>
          The extension can also share an article you choose by hand, so we can
          improve automatic detection on that site. This is off by default: the
          first time you choose an article, the extension asks you, and you can
          change your answer at any time with &ldquo;Share my article
          choices&rdquo; in the extension&rsquo;s options. With sharing on, each
          choice you confirm that can be remembered for the site sends the page
          address, cleaned the same way, the selector that identifies the
          article you chose, what automatic detection found on that page, and
          the extension version. We never send the page&rsquo;s text or title. A
          shared choice is feedback: it is linked to your account and kept until
          you delete your account. Turning sharing off stops future sends;
          choices already shared remain until you delete your account.
        </p>
        <p>
          Apart from a page you save, feedback you send and article choices you
          agreed to share, which article you were reading is something your own
          browser knows and our servers never learn.
        </p>
      </Section>

      <Section heading="Sentence translation and AI">
        <p>
          {cn ? (
            <>
              When you select a sentence or phrase and ask for a translation,
              that text — and the word you clicked, if any — is sent directly to{' '}
              <Term>{L.ai.name}</Term> ({L.ai.entity}), which runs the{' '}
              <Term>{L.ai.model}</Term> model in <Term>{L.ai.location}</Term>.
              No other AI provider or aggregator sits in between.
            </>
          ) : (
            <>
              When you select a sentence or phrase and ask for a translation,
              that text — and the word you clicked, if any — is sent to{' '}
              <Term>{L.ai.model}</Term>, run by <Term>{L.ai.name}</Term> (
              {L.ai.entity}), in <Term>{L.ai.location}</Term>.
            </>
          )}{' '}
          This happens only for text you explicitly select; it does not happen
          as you read.
        </p>
        {cn && L.ai.filingNumber && (
          <p>Model filing number: {L.ai.filingNumber}</p>
        )}
        <p>
          We do not store the sentence or the translation on our servers. We do
          store a billing record that the call happened, what it cost, and when
          — not what it contained. {L.ai.name}&apos;s handling of the text is
          governed by{' '}
          <a
            href={L.ai.privacyUrl}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4 hover:text-foreground"
          >
            their privacy policy
          </a>
          . If you would rather no text left your browser at all, do not use the
          sentence-translation features; word lookup and highlighting do not
          involve an AI provider.
        </p>
      </Section>

      <Section heading="Who else receives your data">
        <p>
          We use the following providers. Each receives only what it needs to do
          its job.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-foreground">
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-medium">Provider</th>
                <th className="py-2 pr-4 font-medium">What it receives</th>
                <th className="py-2 font-medium">Where</th>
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
                    <div className="text-xs">{p.purpose}</div>
                  </td>
                  <td className="py-3 pr-4">{p.data}</td>
                  <td className="py-3">{p.location}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          We do not sell personal data, and we do not share it with advertisers
          or data brokers. We may disclose data if we are legally required to,
          or to protect the service against abuse.
        </p>
        <p>
          {cn
            ? `The operator of ${name} may view your account and billing data for customer support and accounting: your WeChat unionid, credit balance, top-up orders and credit history.`
            : `The operator of ${name} may view your account and billing data for customer support and accounting: your email address, plan, credit balance and credit history.`}
        </p>
      </Section>

      <Section heading="Pronunciation recordings">
        <p>
          In the website and extension, only when you click the pronunciation
          button, your browser may request licensed audio directly from
          Wikimedia Commons. Wikimedia receives the selected recording URL and
          ordinary connection metadata, including your IP address and browser
          referrer where applicable. We do not deliberately send your selected
          sentence or account credentials to the media provider. If a recording
          is unavailable or cannot start playing, pronunciation falls back to
          browser speech synthesis.
        </p>
        {cn && <p>These direct media requests may cross national borders.</p>}
      </Section>

      <Section heading="Payments">
        {cn ? (
          <p>
            Top-ups are paid with <Term>Alipay and WeChat Pay</Term>. Your
            payment account details never reach our servers — the payment
            platform handles them and gives us back only the order result.
            Refunds are covered by our <RefundPolicyLink locale="en" />.
          </p>
        ) : (
          <p>
            Payments are processed by <Term>Stripe</Term>. Your card number
            never reaches our servers — Stripe handles it and gives us back only
            a customer reference, your subscription status, and the last four
            digits for display. Refunds are covered by our{' '}
            <a
              href={legalHref('/refund', 'en')}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Refund Policy
            </a>
            .
          </p>
        )}
      </Section>

      <Section heading="Where your data is stored">
        {cn ? (
          <p>
            Our servers and database run in{' '}
            <Term>
              {CN_EDITION_PROFILE.hosting.provider}’s Hangzhou region (
              {CN_EDITION_PROFILE.hosting.region})
            </Term>
            , in mainland China. The providers in the table above also operate
            in mainland China, so we do not transfer it abroad through them.
            Direct pronunciation media requests may cross national borders as
            described above.
          </p>
        ) : (
          <p>
            Our servers and database run on {LEGAL.hostingProvider} in{' '}
            <Term>{LEGAL.hostingRegion}</Term>. The providers listed above
            operate in their own regions, so using {name} involves your data
            being processed in more than one country.
          </p>
        )}
      </Section>

      <Section heading="Your choices and your rights">
        <List
          items={[
            <>
              <Term>See your data.</Term> Your vocabulary list, statistics and
              billing history are all visible in the app.
            </>,
            <>
              <Term>Delete your data.</Term> Delete your account yourself on the{' '}
              {AppDestinations.settings} page, or email {L.privacyEmail} and we
              will do it for you. See &ldquo;Deleting your account&rdquo; below
              for what is removed and what is kept.
            </>,
            <>
              <Term>Export your data.</Term> Ask at {L.privacyEmail} and we will
              send you a machine-readable copy.
            </>,
            <>
              <Term>Stop the extension.</Term> It only acts on pages you turn it
              on for. Removing it from your browser stops all local processing
              immediately.
            </>,
          ]}
        />
        <p>
          {cn
            ? `Under the Personal Information Protection Law of the People’s Republic of China (the “PIPL”) you have the right to access, copy, correct and supplement your personal information, to restrict or object to its processing, to ask us to delete it, and to withdraw consent. Withdrawing consent does not affect processing already carried out on the basis of it. Write to ${L.privacyEmail} and we will honour these requests.`
            : `Depending on where you live, you may have additional rights — including to correct your data, to object to processing, or to complain to a data protection authority. Write to ${L.privacyEmail} and we will honour those requests regardless of where you are.`}
        </p>
      </Section>

      <Section heading="Deleting your account">
        {cn ? (
          <>
            <p>
              You can delete your account at any time on the{' '}
              {AppDestinations.settings} page by typing DELETE to confirm. The
              deletion is immediate and permanent: your sign-in account, your
              word list, reading statistics, lookup events, saved pages, reader
              documents, feedback you sent, settings and invite code are erased,
              not hidden.
            </p>
            <p>We keep the following records after account deletion:</p>
            <List
              items={[
                <>
                  <Term>Your credit ledger and your top-up order records.</Term>{' '}
                  Financial records are retained for accounting and tax, as well
                  as for billing, refunds and dispute handling.
                </>,
                <>
                  <Term>
                    A keyed hash (HMAC) of your WeChat unionid, and the random
                    identifier of the account it belonged to.
                  </Term>{' '}
                  Signing up again with the same WeChat account does not give a
                  second free trial or invite reward; this hash is how we tell.
                  It cannot be turned back into your WeChat unionid.
                </>,
              ]}
            />
            <p>
              Any credits left in the account are forfeited when it is deleted.
              If you want a refund, ask for it under our{' '}
              <RefundPolicyLink locale="en" /> before you delete the account;
              that page explains how to ask.
            </p>
          </>
        ) : (
          <>
            <p>
              You can delete your account at any time on the{' '}
              {AppDestinations.settings} page. The deletion is immediate and
              permanent: your sign-in account, your word list, reading
              statistics, lookup events, saved pages, reader documents, feedback
              you sent, settings and invite code are erased, not hidden.
            </p>
            <p>We keep the following records after account deletion:</p>
            <p>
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
                  <Term>Your credit ledger and your subscription records.</Term>{' '}
                  Financial records are retained for accounting and tax, as well
                  as the billing purposes described above.
                </>,
                <>
                  <Term>Stripe&apos;s records</Term> of your payments, which
                  Stripe keeps under its own policy.
                </>,
                <>
                  <Term>
                    A keyed hash (HMAC) of your email address, and the random
                    identifier of the account it belonged to.
                  </Term>{' '}
                  Signing up again with the same email does not give a second
                  free trial or invite reward; this hash is how we tell. It
                  cannot be turned back into your email address.
                </>,
              ]}
            />
            <p>
              Any credits left in the account are forfeited when it is deleted.
              If you want a refund, ask for it under our Refund Policy before
              you delete the account.
            </p>
          </>
        )}
      </Section>

      <Section heading="Children">
        <p>
          {name} is not directed at children under 14, and we do not knowingly
          collect their data. If you believe a child has created an account,
          contact {L.privacyEmail} and we will remove it.
        </p>
      </Section>

      <Section heading="Changes to this policy">
        <p>
          {cn
            ? 'If we change what we collect or who receives it, we will publish the revised policy on this page, with its effective date.'
            : 'If we change what we collect or who receives it, we will update this page and the date at the top, and — for a change that materially affects you — tell you by email before it takes effect.'}
        </p>
      </Section>

      <Section heading="Dictionary data">
        <p>
          Word definitions come from third-party dictionaries. The{' '}
          <a
            href={legalHref('/data-sources', 'en')}
            className="underline underline-offset-4 hover:text-foreground"
          >
            Data sources
          </a>{' '}
          page names each source and how it is licensed.
        </p>
      </Section>

      <Section heading="Contact">
        <p>
          Privacy questions and data requests: <Term>{L.privacyEmail}</Term>.
          Everything else: <Term>{L.contactEmail}</Term>.
        </p>
      </Section>
    </LegalPage>
  )
}
