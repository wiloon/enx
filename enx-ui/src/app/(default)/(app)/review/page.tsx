import { getLocale } from 'next-intl/server'
import ServerLanguageSync from '@/components/site/ServerLanguageSync'
import type { UiLanguage } from '@/lib/uiLanguage'
import ReviewSession from './ReviewSession'

export default async function ReviewPage() {
  const locale = (await getLocale()) as UiLanguage
  return (
    <>
      <ServerLanguageSync language={locale} />
      <ReviewSession />
    </>
  )
}
