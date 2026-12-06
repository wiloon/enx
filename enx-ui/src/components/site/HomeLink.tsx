'use client'

import type { MouseEvent, ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage } from '@/lib/uiLanguage'
import { uiLanguageOfPathname } from '@/lib/uiLanguageBar'
import type { UiLanguage } from '@/lib/uiLanguage'

// The header logo. Off the landing page it is a plain link home. On it,
// Next sees "/#features" -> "/" as the same page and leaves the scroll
// position alone, so scroll back to the top ourselves and drop the hash.
export default function HomeLink({
  className,
  children,
  onClick: beforeNavigate,
  language,
}: {
  /** The language the page is rendered in, when the URL does not carry it. */
  language?: UiLanguage
  className: string
  children: ReactNode
  /** Runs first; calling preventDefault takes over the navigation. */
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void
}) {
  const pathname = usePathname()
  // The landing page in the current UI language: "/" or "/zh". Read from the
  // URL, not next-intl: /welcome renders this link outside the intl provider.
  const defaultLanguage = currentUiDefaultLanguage()
  const home = hrefInUiLanguage(
    '/',
    language ?? uiLanguageOfPathname(pathname, defaultLanguage),
    defaultLanguage
  )

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    beforeNavigate?.(e)
    if (e.defaultPrevented) return
    // Let modified clicks (new tab / window) through untouched.
    if (pathname !== home || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return
    e.preventDefault()
    const reduceMotion = window.matchMedia?.(
      '(prefers-reduced-motion: reduce)'
    ).matches
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
    if (window.location.hash) {
      const { pathname: path, search } = window.location
      history.replaceState(history.state, '', path + search)
    }
  }

  return (
    <Link
      href={home}
      className={className}
      onClick={onClick}
      {...(pathname === home ? { 'data-no-progress': true } : {})}
    >
      {children}
    </Link>
  )
}
