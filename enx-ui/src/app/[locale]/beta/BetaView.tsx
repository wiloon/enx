import { useLocale, useTranslations } from 'next-intl'
import SiteHeader from '@/components/site/SiteHeader'
import SiteFooter from '@/components/site/SiteFooter'
import BetaCredits from '@/components/beta/BetaCredits'
import { LEGAL } from '@/lib/legal'
import { currentEdition, currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage, type UiLanguage } from '@/lib/uiLanguage'
import { FeedbackControls } from '../../../../messages/en.json'

// The /beta page (#1323): what the closed beta is, what testers get and how
// feedback is rewarded. Plain prose in both languages from the same message
// keys; not a LegalPage, so no effective date or translation notice.
export default function BetaView({ inviteToken }: { inviteToken?: string }) {
  const t = useTranslations('Beta')
  const tFooter = useTranslations('SiteFooter')
  const footer = tFooter('sendFeedback')
  // The account menu and Help still show their English controls in both languages.
  const { accountMenu, help } = FeedbackControls
  const locale = useLocale() as UiLanguage
  const defaultLanguage = currentUiDefaultLanguage()
  type BetaKey = Parameters<typeof t>[0]
  const guideLink = (path: string, chunks: React.ReactNode) => (
    <a
      href={hrefInUiLanguage(path, locale, defaultLanguage)}
      className="underline hover:text-foreground"
    >
      {chunks}
    </a>
  )
  const sections = [
    { id: 'what', heading: 'whatHeading', paragraphs: ['whatBody'] },
  ] as const
  const closing = [
    { id: 'reward', heading: 'rewardHeading', paragraphs: ['rewardBody'] },
    { id: 'who', heading: 'whoHeading', paragraphs: ['whoBody'] },
  ] as const
  const renderSection = (section: {
    id: string
    heading: BetaKey
    paragraphs: readonly BetaKey[]
  }) => (
    <section
      key={section.id}
      aria-labelledby={`beta-${section.id}`}
      className="space-y-3"
    >
      <h2 id={`beta-${section.id}`} className="text-2xl font-semibold">
        {t(section.heading)}
      </h2>
      {section.paragraphs.map((key) => (
        <p key={key} className="leading-relaxed">
          {t(key)}
        </p>
      ))}
    </section>
  )
  return (
    <>
      <SiteHeader />
      <main
        lang={locale}
        className="mx-auto max-w-3xl space-y-10 px-4 py-16 sm:px-6"
      >
        <h1 className="text-4xl font-bold tracking-tight">{t('title')}</h1>
        {sections.map(renderSection)}
        <section aria-labelledby="beta-get" className="space-y-3">
          <h2 id="beta-get" className="text-2xl font-semibold">
            {t('getHeading')}
          </h2>
          <BetaCredits token={inviteToken} />
          {(['getBadge', 'getSame', 'getFounding'] as const).map((key) => (
            <p key={key} className="leading-relaxed">
              {t(key)}
            </p>
          ))}
        </section>
        <section aria-labelledby="beta-install" className="space-y-3">
          <h2 id="beta-install" className="text-2xl font-semibold">
            {t('installHeading')}
          </h2>
          <p className="leading-relaxed">
            {t.rich('installBody', {
              welcome: (chunks) => guideLink('/welcome', chunks),
              help: (chunks) => guideLink('/help/install', chunks),
            })}
          </p>
        </section>
        <section aria-labelledby="beta-feedback" className="space-y-3">
          <h2 id="beta-feedback" className="text-2xl font-semibold">
            {t('feedbackHeading')}
          </h2>
          <p className="leading-relaxed">{t('feedbackIntro')}</p>
          <ol className="list-decimal space-y-2 pl-6 leading-relaxed [overflow-wrap:anywhere]">
            <li>{t('channelExtension')}</li>
            <li>
              {currentEdition() === 'cn'
                ? t('channelWebsiteCn', { footer })
                : t('channelWebsite', { footer, accountMenu, help })}
            </li>
            <li>
              {t.rich('channelEmail', {
                mail: () => (
                  <a
                    href={`mailto:${LEGAL.contactEmail}`}
                    className="underline hover:text-foreground"
                  >
                    {LEGAL.contactEmail}
                  </a>
                ),
              })}
            </li>
          </ol>
          <p className="leading-relaxed">{t('feedbackTelegram')}</p>
        </section>
        {closing.map(renderSection)}
      </main>
      <SiteFooter />
    </>
  )
}
