import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import {
  CN_EDITION_PROFILE,
  publicSecurityQueryUrl,
  type CnEditionProfile,
} from '@/lib/cnEdition'
import {
  currentEdition,
  reviewMode,
  currentUiDefaultLanguage,
  offeredUiLanguages,
  themeSwitchEnabled,
} from '@/lib/runtimeEnv'
import { editionLegal } from '@/lib/legal'
import { SITE } from '@/lib/site'
import { hrefInUiLanguage, offersLanguageChoice } from '@/lib/uiLanguage'
import FeedbackEntry from './FeedbackEntry'
import LogoMark from './LogoMark'
import ThemeSwitch from './ThemeSwitch'

// `profile` is the China edition's public profile (#1424); the deployment's
// edition selects it unless a caller passes one.
export default function SiteFooter({
  profile = currentEdition() === 'cn' ? CN_EDITION_PROFILE : null,
}: {
  profile?: CnEditionProfile | null
}) {
  const t = useTranslations('SiteFooter')
  const language = useLocale()
  // Localised pages (the legal set) stay in the page's UI language; the rest
  // have one URL (ADR-096).
  const defaultLanguage = currentUiDefaultLanguage()
  const href = (path: string) =>
    hrefInUiLanguage(path, language, defaultLanguage)
  const year = new Date().getFullYear()
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
        <div>
          <div className="flex items-center gap-2 font-semibold">
            <LogoMark className="h-5 w-5 shrink-0" />
            {SITE.name}
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{t('tagline')}</p>
        </div>

        <div>
          <h3 className="text-sm font-medium">{t('product')}</h3>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            {currentEdition() !== 'cn' && !profile && (
              <li>
                <a
                  href={SITE.chromeWebStoreUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-foreground"
                >
                  {t('addToChrome')}
                </a>
              </li>
            )}
            <li>
              <Link href={href('/pricing')} className="hover:text-foreground">
                {t('pricing')}
              </Link>
            </li>
            {!reviewMode() && (
              <li>
                <Link
                  href={href(SITE.appPath)}
                  className="hover:text-foreground"
                >
                  {t('goToApp')}
                </Link>
              </li>
            )}
          </ul>
        </div>

        <div>
          <h3 className="text-sm font-medium">{t('resources')}</h3>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            {!reviewMode() && (
              <li>
                <Link href={href('/help')} className="hover:text-foreground">
                  {t('help')}
                </Link>
              </li>
            )}
            <li>
              <FeedbackEntry
                label={t('sendFeedback')}
                signInOffered={!reviewMode()}
                contactEmail={editionLegal().contactEmail}
                copy={{
                  title: t('feedbackTitle'),
                  intro: t('feedbackIntro'),
                  close: t('feedbackClose'),
                  label: t('feedbackLabel'),
                  placeholder: t('feedbackPlaceholder'),
                  charactersLeft: t.raw('feedbackCharactersLeft'),
                  send: t('feedbackSend'),
                  sending: t('feedbackSending'),
                  pageUrlLabel: t('feedbackPageUrlLabel'),
                  noPage: t('feedbackNoPage'),
                  urlHelp: t('feedbackUrlHelp'),
                  sent: t('feedbackSent'),
                  signIn: t('feedbackSignIn'),
                  emailUs: t('feedbackEmailUs'),
                  copyEmail: t('feedbackCopyEmail'),
                  copied: t('feedbackCopied'),
                  copyFailed: t('feedbackCopyFailed'),
                  dailyLimit: t('feedbackDailyLimit'),
                  rateLimited: t('feedbackRateLimited'),
                  invalidUrl: t('feedbackInvalidUrl'),
                  failed: t('feedbackFailed'),
                }}
              />
            </li>
            <li>
              <a
                href={SITE.githubUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground"
              >
                GitHub
              </a>
            </li>
          </ul>
        </div>

        {/* The Chrome Web Store listing and Stripe both link to these, and
            users look for them in exactly this corner. */}
        <div>
          <h3 className="text-sm font-medium">{t('legal')}</h3>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            <li>
              <Link href={href('/privacy')} className="hover:text-foreground">
                {t('privacy')}
              </Link>
            </li>
            <li>
              <Link href={href('/terms')} className="hover:text-foreground">
                {t('terms')}
              </Link>
            </li>
            <li>
              <Link href={href('/refund')} className="hover:text-foreground">
                {t('refund')}
              </Link>
            </li>
            <li>
              <Link
                href={href('/data-sources')}
                className="hover:text-foreground"
              >
                {t('dataSources')}
              </Link>
            </li>
            {offersLanguageChoice(offeredUiLanguages()) && (
              <li>
                {/* One link is enough: each legal page carries its own
                    language switch, so this only has to get the reader to
                    the set in the other language. */}
                <Link
                  href={hrefInUiLanguage(
                    '/terms',
                    language === 'zh' ? 'en' : 'zh',
                    defaultLanguage
                  )}
                  className="hover:text-foreground"
                >
                  {t('otherLanguageTerms')}
                </Link>
              </li>
            )}
          </ul>
        </div>
      </div>
      {themeSwitchEnabled() && (
        <div className="flex justify-center px-4 pb-6">
          <ThemeSwitch
            name="footer-theme"
            labels={{
              group: t('themeLabel'),
              light: t('themeLight'),
              dark: t('themeDark'),
              system: t('themeSystem'),
            }}
          />
        </div>
      )}
      <div className="border-t border-border/60 px-4 py-6 text-center text-xs text-muted-foreground">
        {profile ? (
          <p>
            {profile.siteName} · © {year} {profile.operator} ·{' '}
            <a
              href={profile.icp.url}
              target="_blank"
              rel="noreferrer"
              className="hover:text-foreground"
            >
              {profile.icp.number}
            </a>
            {profile.publicSecurityRecord && (
              <>
                {' · '}
                <a
                  href={publicSecurityQueryUrl(profile.publicSecurityRecord)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={profile.publicSecurityBadge}
                    alt=""
                    width={14}
                    height={14}
                  />
                  {profile.publicSecurityRecord.number}
                </a>
              </>
            )}
          </p>
        ) : (
          <>
            © {year} {SITE.name}
          </>
        )}
      </div>
    </footer>
  )
}
