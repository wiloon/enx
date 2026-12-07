import type { ReactNode } from 'react'
import Link from 'next/link'
import { useLocale, useTranslations } from 'next-intl'
import SiteHeader from '@/components/site/SiteHeader'
import SiteFooter from '@/components/site/SiteFooter'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'

// The frame both editions' pricing pages share: site header, page heading
// with an edition's intro, the edition's sections, and the closing note.
export default function PricingShell({
  intro,
  note,
  children,
}: {
  intro: string
  note: ReactNode
  children: ReactNode
}) {
  const t = useTranslations('PricingPage')
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-6xl space-y-16 px-4 py-16 sm:px-6">
        <header className="mx-auto max-w-2xl text-center">
          <h1 className="text-4xl font-bold tracking-tight">{t('heading')}</h1>
          <p className="mt-4 text-lg text-muted-foreground">{intro}</p>
        </header>
        {children}
        <p className="text-center text-sm text-muted-foreground">{note}</p>
      </main>
      <SiteFooter />
    </>
  )
}

// The top-up section both editions show: heading, an optional rule above the
// cards, the edition's cards, and an optional line below them.
export function TopupSection({
  rule,
  after,
  children,
}: {
  rule?: ReactNode
  after?: ReactNode
  children: ReactNode
}) {
  const t = useTranslations('PricingPage')
  return (
    <section aria-labelledby="topup-heading" className="space-y-4">
      <h2 id="topup-heading" className="text-2xl font-semibold">
        {t('topupHeading')}
      </h2>
      {rule}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">{children}</div>
      {after}
    </section>
  )
}

// The `refund` and `terms` tags of a pricing note, linking to those pages in
// the current UI language.
export function usePolicyLinks() {
  const language = useLocale()
  const policyLink = (path: string) =>
    function PolicyLink(chunks: ReactNode) {
      return (
        <Link
          href={hrefInUiLanguage(path, language, currentUiDefaultLanguage())}
          className="underline hover:text-foreground"
        >
          {chunks}
        </Link>
      )
    }
  return { refund: policyLink('/refund'), terms: policyLink('/terms') }
}
