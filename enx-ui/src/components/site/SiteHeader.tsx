import { useLocale, useTranslations } from 'next-intl'
import {
  currentEdition,
  reviewMode,
  currentUiDefaultLanguage,
} from '@/lib/runtimeEnv'
import { SITE } from '@/lib/site'
import { hrefInUiLanguage, type UiLanguage } from '@/lib/uiLanguage'
import BrandMark from './BrandMark'
import ChromeStoreCta from './ChromeStoreCta'
import GitHubIcon from './GitHubIcon'
import HeaderAuthLinks from './HeaderAuthLinks'
import HomeLink from './HomeLink'
import SiteMobileMenu from './SiteMobileMenu'
import { siteNavFor } from './siteNav'
import UiLanguageSwitch from './UiLanguageSwitch'

// Left: the section links you read (SITE_NAV). Right: GitHub as an icon, the
// UI language switch, Sign in and the one solid CTA, the things you do. Nav text is neutral so brand
// colour stays on the CTA (docs/agents/ui-design.md). Below lg the section
// links, GitHub and the switch move into SiteMobileMenu, and below sm the CTA joins them.
// Allow each group to take another row when enlarged text needs more room.
const quietLink =
  'rounded-sm text-sm text-foreground/70 transition-colors hover:text-foreground active:text-foreground/80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring'

export default function SiteHeader({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('SiteHeader')
  const nav = useTranslations('SiteNav')
  const language = useLocale()
  const edition = currentEdition()
  const cn = edition === 'cn'
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur">
      <div
        className={`mx-auto flex min-h-14 flex-wrap items-center gap-3 px-4 py-3 sm:gap-6 sm:px-6 ${compact ? 'max-w-2xl' : 'max-w-6xl'}`}
      >
        <HomeLink
          className="flex shrink-0 items-center gap-2 font-semibold"
          language={compact ? (language as UiLanguage) : undefined}
        >
          <BrandMark />
        </HomeLink>

        {!compact && (
          <nav
            aria-label={t('mainNav')}
            className="hidden flex-auto flex-wrap items-center gap-6 lg:flex"
          >
            {siteNavFor(reviewMode()).map((item) => (
              <a
                key={item.href}
                href={hrefInUiLanguage(
                  item.href,
                  language,
                  currentUiDefaultLanguage()
                )}
                className={quietLink}
              >
                {nav(item.key)}
              </a>
            ))}
          </nav>
        )}

        <div className="ml-auto flex flex-wrap items-center justify-end gap-3 sm:gap-4">
          {!compact && (
            <a
              href={SITE.githubUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="GitHub"
              title="GitHub"
              className={`hidden lg:inline-flex ${quietLink}`}
            >
              <GitHubIcon className="h-5 w-5" />
            </a>
          )}
          <UiLanguageSwitch
            variant="bar"
            className={`${compact ? 'inline-flex' : 'hidden lg:inline-flex'} ${quietLink}`}
          />
          {!compact && !reviewMode() && <HeaderAuthLinks />}
          {!compact && !cn && (
            <ChromeStoreCta className="hidden whitespace-nowrap rounded-md sm:inline-block bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground transition-opacity hover:opacity-90 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
              {t('addToChrome')}
            </ChromeStoreCta>
          )}
          {!compact && <SiteMobileMenu />}
        </div>
      </div>
    </header>
  )
}
