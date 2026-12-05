'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { X } from 'lucide-react'
import {
  currentUiDefaultLanguage,
  offeredUiLanguages,
} from '@/lib/runtimeEnv'
import {
  offersLanguageChoice,
  uiLanguageChoiceCookie,
  uiLanguageSwitch,
} from '@/lib/uiLanguage'
import type { UiLanguage } from '@/lib/uiLanguage'
import {
  LANGUAGE_BAR_SHOWN_KEY,
  languageBarOffer,
  uiLanguageOfPathname,
} from '@/lib/uiLanguageBar'

// Mounted by app/[locale]/layout.tsx for every localised public page, and by
// /welcome with `renderedLocale` (ADR-106). Two jobs, both after hydration:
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
  renderedLocale,
}: {
  // Each prompt is written in the language it offers, from that language's
  // message file; closeLabel is in the current page's language.
  prompts: Record<UiLanguage, string>
  closeLabel: string
  // Set on a page localised by choice (/welcome, ADR-106): its language is
  // the one rendered, not the URL's, a visit never rewrites the choice, and
  // accepting the offer writes the choice and refreshes the route in place.
  renderedLocale?: UiLanguage
}) {
  const pathname = usePathname()
  const router = useRouter()
  const byChoice = renderedLocale !== undefined
  const defaultLanguage = currentUiDefaultLanguage()
  const page = renderedLocale ?? uiLanguageOfPathname(pathname, defaultLanguage)
  const canOffer = offersLanguageChoice(offeredUiLanguages())
  const [offer, setOffer] = useState<UiLanguage | null>(null)
  const shownOnPath = useRef<string | null>(null)

  useEffect(() => {
    if (!byChoice) document.cookie = uiLanguageChoiceCookie(page)
  }, [byChoice, page, pathname])

  // Back/forward cache restore keeps this component mounted with its old
  // pathname, so neither effect reruns: record the page again (an intervening
  // page may have changed the cookie) and drop a prompt already seen.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      if (!byChoice) document.cookie = uiLanguageChoiceCookie(page)
      setOffer(null)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [byChoice, page])

  // First appearance: the pathname the first prompt belongs to stays in the
  // ref, so a later navigation hides it without running the rule again.
  useEffect(() => {
    if (shownOnPath.current !== null) {
      if (shownOnPath.current !== pathname) setOffer(null)
      return
    }
    // English-only rollout (ADR-108): no offer, and the once-only marker stays
    // unclaimed so the bar can still appear after rollout.
    if (!canOffer) return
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
  }, [page, pathname, canOffer])

  // The header switch can reach the offered language without a navigation:
  // the offer is then redundant, and must not return when the page switches
  // back, so it is dropped from state rather than only hidden.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (offer !== null && offer === page) setOffer(null)
  }, [offer, page])

  if (offer === null || offer === page) return null
  const next = byChoice
    ? null
    : uiLanguageSwitch(pathname, offer, defaultLanguage)
  if (next !== null && next.kind !== 'navigate') return null

  const offerClass =
    'font-medium text-brand underline-offset-4 hover:underline active:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
  const accept = () => {
    document.cookie = uiLanguageChoiceCookie(offer)
    setOffer(null)
    router.refresh()
  }

  return (
    <div
      role="region"
      aria-label={prompts[offer]}
      data-testid="ui-language-bar"
      className="fixed inset-x-3 bottom-4 z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground shadow-lg"
    >
      {next === null ? (
        <button
          type="button"
          lang={LANG_ATTR[offer]}
          onClick={accept}
          className={offerClass}
        >
          {prompts[offer]}
        </button>
      ) : (
        <Link href={next.href} lang={LANG_ATTR[offer]} className={offerClass}>
          {prompts[offer]}
        </Link>
      )}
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
