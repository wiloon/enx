import { getLocale, getTranslations } from 'next-intl/server'
import SiteHeader from '@/components/site/SiteHeader'
import UiLanguageBar from '@/components/site/UiLanguageBar'
import BetaJoin from '@/components/beta/BetaJoin'
import type { UiLanguage } from '@/lib/uiLanguage'

// Closed-beta claim page (ADR-102 Decision 6). Outside [locale] and localised
// by choice (ADR-106), like /welcome: the language is the choice cookie's,
// then the deployment default. Dynamic: it reads the request's cookie.
export const dynamic = 'force-dynamic'

// A path segment may arrive percent-encoded; a malformed one stays as is.
function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export default async function JoinPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const locale = (await getLocale()) as UiLanguage
  const offer = async (language: UiLanguage) =>
    (await getTranslations({ locale: language, namespace: 'UiLanguageBar' }))(
      'offer'
    )
  const current = await getTranslations({
    locale,
    namespace: 'UiLanguageBar',
  })
  return (
    <>
      <SiteHeader compact />
      <BetaJoin token={safeDecode(token)} />
      <UiLanguageBar
        prompts={{ en: await offer('en'), zh: await offer('zh') }}
        closeLabel={current('close')}
        renderedLocale={locale}
      />
    </>
  )
}
