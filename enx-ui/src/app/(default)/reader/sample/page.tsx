'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useAuthContext } from '@/auth/context'
import { currentUiDefaultLanguage } from '@/lib/runtimeEnv'
import { hrefInUiLanguage, isUiLanguage } from '@/lib/uiLanguage'
import SampleArticle from '@/components/reader/SampleArticle'
import { requestReaderMode, webStoreUrl } from '@/lib/enxExtension'
import { useExtensionStatus } from '@/hooks/useExtensionStatus'

// The sample article (ADR-047 Decision 8). Outside the (app) group, so it
// needs no sign-in, and never saved, so it never expires.
export default function SampleArticlePage() {
  // The article is on the page from the first render, so ask the extension
  // to enable learning mode right away (ADR-019). No-op without it.
  useEffect(() => {
    requestReaderMode()
  }, [])
  const extensionStatus = useExtensionStatus()
  const storeUrl = webStoreUrl()
  const params = useSearchParams()
  const { isLoaded, isSignedIn } = useAuthContext()
  const source = params.get('source')
  const language = params.get('lang')
  const defaultLanguage = currentUiDefaultLanguage()
  const home = hrefInUiLanguage(
    '/',
    source === 'landing' && isUiLanguage(language) ? language : defaultLanguage,
    defaultLanguage
  )

  let returnLink: { href: string; label: string } | undefined
  if (source === 'landing') {
    returnLink = { href: home, label: 'Back to home' }
  } else if (source === 'reader') {
    returnLink = { href: '/reader', label: 'Back to Reader' }
  } else if (isLoaded) {
    returnLink = isSignedIn
      ? { href: '/app', label: 'Go to app' }
      : { href: home, label: 'Back to home' }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-6">
      {returnLink && (
        <div>
          <Link
            href={returnLink.href}
            className="rounded-sm text-sm text-brand underline-offset-4 hover:underline active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {returnLink.label}
          </Link>
        </div>
      )}
      <p className="text-sm font-medium text-muted-foreground">
        Sample article · Click any word to look it up
      </p>
      {extensionStatus === 'not-installed' && (
        <p className="rounded-md border border-warning bg-warning-muted text-warning-foreground p-3 text-sm">
          {storeUrl ? (
            <a
              href={storeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline"
            >
              Install the Catglish extension
            </a>
          ) : (
            <span className="font-medium">Install the Catglish extension</span>
          )}{' '}
          to click any word on this page for its definition.
        </p>
      )}
      <SampleArticle />
    </div>
  )
}
