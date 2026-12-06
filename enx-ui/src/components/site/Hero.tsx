import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import { SITE } from '@/lib/site'
import { currentEdition, currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'
import ChromeStoreCta from './ChromeStoreCta'
import HeroSecondaryCta from './HeroSecondaryCta'
import { usePlanPresentation } from './usePlanPresentation'

const PRIMARY =
  'w-full rounded-md bg-brand px-5 py-2.5 text-sm font-medium text-brand-foreground transition-opacity hover:opacity-90 sm:w-auto'
const SECONDARY =
  'w-full rounded-md border border-border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-muted active:bg-muted/80 sm:w-auto'

export default function Hero() {
  const t = useTranslations('Landing.Hero')
  const language = useLocale()
  const { subscriptionPlans } = usePlanPresentation()
  const cn = currentEdition() === 'cn'
  return (
    <section className="mx-auto max-w-6xl px-4 pt-16 pb-10 text-center sm:px-6 sm:pt-24">
      {/* The headline stays English on /zh: it is the product's claim, and
          the visitors are learning English (owner decision, #1200). */}
      <h1
        lang="en"
        className="mx-auto max-w-3xl text-4xl font-bold tracking-tight text-balance sm:text-5xl lg:max-w-none"
      >
        {t('tagline')}
      </h1>
      {language === 'zh' && (
        <p
          lang="zh-Hans"
          className="mx-auto mt-4 max-w-2xl text-2xl font-semibold text-balance"
        >
          {t('gloss')}
        </p>
      )}
      <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground">
        {t('subtitle')}
      </p>
      <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
        {cn ? (
          <>
            {/* The China review site has no extension listing yet: a
                non-link note, and no sample reader to send visitors to. */}
            <span className={`${PRIMARY} cursor-default opacity-70`}>
              {t('extensionComingSoon')}
            </span>
            <a href="#how-it-works" className={SECONDARY}>
              {t('seeHow')}
            </a>
          </>
        ) : (
          <>
            <ChromeStoreCta
              className={PRIMARY}
              installed={
                <Link href={SITE.appPath} className={PRIMARY}>
                  {t('goToApp')} <span aria-hidden="true">→</span>
                </Link>
              }
            >
              {t('addToChrome')}
            </ChromeStoreCta>
            <HeroSecondaryCta />
          </>
        )}
      </div>
      {!cn && (
        <p className="mt-4 text-sm text-muted-foreground">
          {t.rich('pricingLine', {
            price: subscriptionPlans[0].priceLabel,
            link: (chunks) => (
              <Link
                href={hrefInUiLanguage(
                  '/pricing',
                  language,
                  currentUiDefaultLanguage()
                )}
                className="underline hover:text-foreground"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </section>
  )
}
