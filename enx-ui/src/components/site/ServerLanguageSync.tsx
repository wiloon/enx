'use client'

import { useEffect } from 'react'
import { useLocale } from 'next-intl'
import { useRouter } from 'next/navigation'
import type { UiLanguage } from '@/lib/uiLanguage'

// Mounted by a page that follows the UI language choice (AuthPageFrame). A
// client navigation into it keeps the root layout of the page it left, so the
// document language and the auth widget still carry that page's language
// while the page is rendered in the right one. Re-render the route in place
// when the two disagree.
export default function ServerLanguageSync({
  language,
}: {
  language: UiLanguage
}) {
  const layoutLanguage = useLocale()
  const router = useRouter()
  useEffect(() => {
    if (layoutLanguage !== language) router.refresh()
  }, [layoutLanguage, language, router])
  return null
}
