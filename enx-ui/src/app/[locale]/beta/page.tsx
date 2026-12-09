import type { Metadata } from 'next'
import { createTranslator } from 'next-intl'
import { serverUiLanguageConfig } from '@/lib/runtimeEnv'
import { localisedAlternates } from '@/lib/uiLanguage'
import { pageUiLanguage } from '../pageLocale'
import BetaView from './BetaView'

// /beta and its other-language twin, ADR-096 Decision 3 and ADR-106
// Decision 4. Rendered per request from the layout (ADR-105).

export async function generateMetadata({
  params,
}: PageProps<'/[locale]/beta'>): Promise<Metadata> {
  const locale = await pageUiLanguage(params)
  const config = serverUiLanguageConfig()
  const t = createTranslator({
    locale,
    messages: (await import(`../../../../messages/${locale}.json`)).default,
    namespace: 'Beta',
  })
  return {
    title: t('title'),
    description: t('description'),
    alternates: localisedAlternates(
      '/beta',
      locale,
      config.defaultLanguage,
      config.offered
    ),
  }
}

export default async function BetaPage({
  params,
  searchParams,
}: PageProps<'/[locale]/beta'>) {
  await pageUiLanguage(params)
  // Only a single non-empty ?invite= counts; an array or empty value is absent.
  const { invite } = (await searchParams) ?? {}
  return (
    <BetaView
      inviteToken={typeof invite === 'string' && invite ? invite : undefined}
    />
  )
}
