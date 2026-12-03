'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { X } from 'lucide-react'
import { uiLanguageChoiceCookie, uiLanguageSwitch } from '@/lib/uiLanguage'
import type { UiLanguage } from '@/lib/uiLanguage'
import {
  LANGUAGE_BAR_SHOWN_KEY,
  languageBarOffer,
  uiLanguageOfPathname,
} from '@/lib/uiLanguageBar'

// Mounted by app/[locale]/layout.tsx for every localised public page
// (ADR-106). Two jobs, both after hydration:
// - record the language of each page visit as the UI language choice, client
//   navigation included, so a later visit overwrites the earlier one;
// - once per browser, offer the other language when the first preferred
//   language is the other one of en / zh.
// The server renders nothing for the bar, so it is absent from the HTML.

const LANG_ATTR: Record<UiLanguage, string> = { en: 'en', zh: 'zh-Hans' }

// Storage may be blocked; then the once-only marker cannot be kept, so the
// bar stays away rather than appearing on every visit.
function claimFirstAppearance(): boolean {
  try {
    if (window.localStorage.getItem(LANGUAGE_BAR_SHOWN_KEY) !== null) {
      return false
    }
    window.localStorage.setItem(LANGUAGE_BAR_SHOWN_KEY, '1')
    return true
  } catch {
    return false
  }
}

export default function UiLanguageBar({
  prompts,
  closeLabel,
}: {
  // Each prompt is written in the language it offers, from that language's
  // message file; closeLabel is in the current page's language.
  prompts: Record<UiLanguage, string>
  closeLabel: string
}) {
  const pathname = usePathname()
  const page = uiLanguageOfPathname(pathname)
  const [offer, setOffer] = useState<UiLanguage | null>(null)
  const shownOnPath = useRef<string | null>(null)

  useEffect(() => {
    document.cookie = uiLanguageChoiceCookie(page)
  }, [page, pathname])

  // Back/forward cache restore keeps this component mounted with its old
  // pathname, so neither effect reruns: record the page again (an intervening
  // page may have changed the cookie) and drop a prompt already seen.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      document.cookie = uiLanguageChoiceCookie(page)
      setOffer(null)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [page])

  // First appearance: the pathname the first prompt belongs to stays in the
  // ref, so a later navigation hides it without running the rule again.
  useEffect(() => {
    if (shownOnPath.current !== null) {
      if (shownOnPath.current !== pathname) setOffer(null)
      return
    }
    const wanted = languageBarOffer({
      page,
      languages: window.navigator.languages ?? [],
      shown: false,
    })
    if (wanted === null || !claimFirstAppearance()) return
    shownOnPath.current = pathname
    // Browser-only state (languages, storage) read after hydration, so the
    // server HTML never carries the bar.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOffer(wanted)
  }, [page, pathname])

  if (offer === null) return null
  const next = uiLanguageSwitch(pathname, offer)
  if (next.kind !== 'navigate') return null

  return (
    <div
      role="region"
      aria-label={prompts[offer]}
      data-testid="ui-language-bar"
      className="fixed inset-x-3 top-16 z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground shadow-lg"
    >
      <Link
        href={next.href}
        lang={LANG_ATTR[offer]}
        className="font-medium text-brand underline-offset-4 hover:underline active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {prompts[offer]}
      </Link>
      <button
        type="button"
        aria-label={closeLabel}
        onClick={() => setOffer(null)}
        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-[0.97] active:bg-accent/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  )
}
