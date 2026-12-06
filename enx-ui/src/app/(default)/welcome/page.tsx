import { getLocale, getTranslations } from 'next-intl/server'
import UiLanguageBar from '@/components/site/UiLanguageBar'
import WelcomeGuide from '@/components/welcome/WelcomeGuide'
import { loadTrialTerms } from '@/lib/trialTerms'
import type { UiLanguage } from '@/lib/uiLanguage'

// First-run onboarding (ADR-047). Outside the (app) group so a signed-out
// visitor sees it; the extension opens it with ?src=install on install.
// Dynamic: the sign-in step reads trial terms from enx-api (#1238).
export const dynamic = 'force-dynamic'

export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<{ src?: string }>
}) {
  const [{ src }, trialTerms] = await Promise.all([
    searchParams,
    loadTrialTerms(),
  ])
  // The language is the choice cookie's, resolved by i18n/request.ts (ADR-106).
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
      <WelcomeGuide fromInstall={src === 'install'} trialTerms={trialTerms} />
      <UiLanguageBar
        prompts={{ en: await offer('en'), zh: await offer('zh') }}
        closeLabel={current('close')}
        renderedLocale={locale}
      />
    </>
  )
}
