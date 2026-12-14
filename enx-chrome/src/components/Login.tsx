import { useAuthSession } from '@/lib/auth'
import { sendToBackground } from '@/lib/messaging'
import { errorAtom, signingOutAtom } from '@/store/atoms'
import { useAtom, useAtomValue } from 'jotai'
import { useEffect, type ReactNode } from 'react'
import { ArrowRightIcon } from '@heroicons/react/24/outline'
import CatglishLogo from '@/components/CatglishLogo'
import { PopupReadAnyway } from '@/components/ReadAnywayButton'

interface LoginProps {
  onLoginSuccess?: () => void
  /** Rendered once the user is signed in. */
  children?: ReactNode
  /** ADR-095: above the sign-in card in anonymous mode (e.g. LearningModeCard). */
  beforeSignIn?: ReactNode
}

/**
 * Auth gate for the popup. Shows a loading placeholder, then either the
 * sign-in card (signed out) or `children` (signed in).
 */
export default function Login({
  onLoginSuccess,
  children,
  beforeSignIn,
}: LoginProps) {
  const { isLoaded, isSignedIn } = useAuthSession()
  const [error] = useAtom(errorAtom)
  const signingOut = useAtomValue(signingOutAtom)

  useEffect(() => {
    if (isLoaded && isSignedIn) {
      onLoginSuccess?.()
    }
  }, [isLoaded, isSignedIn, onLoginSuccess])

  if (!isLoaded) {
    return (
      <div className="flex items-center justify-center gap-2 px-4 py-12 text-sm text-muted-foreground">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-muted-foreground" />
        {signingOut ? 'Signing out…' : 'Loading…'}
      </div>
    )
  }

  if (isSignedIn) {
    return <>{children}</>
  }

  // OAuth (Google/GitHub) can't complete inside the extension popup -- the
  // popup is destroyed the moment it loses focus. Sign in on the website
  // instead (full-page Clerk UI, OAuth works there); the extension then picks
  // up the session automatically via the selected auth adapter's sync host.
  //
  // ADR-020: the background service worker opens the tab (the popup is already
  // gone by the time chrome.tabs.create resolves), records the tab the user
  // came from, and switches focus back once /extension/connected reports the
  // sign-in.
  const openWebSignIn = () => {
    sendToBackground({ action: 'openWebSignIn' })
  }

  return (
    <>
      {beforeSignIn}
      <div className="px-4 py-7">
        <div className="flex flex-col items-center text-center">
          <CatglishLogo className="h-14 w-14 rounded-2xl shadow-lg shadow-brand/20" />
          <h2 className="mt-4 text-base font-semibold text-foreground">
            Sign in to Catglish
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Sign in to highlight new words and look them up as you read.
          </p>
        </div>

        {error && (
          <div className="mt-3">
            <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
            <PopupReadAnyway />
          </div>
        )}

        <button
          type="button"
          onClick={openWebSignIn}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2.5 text-sm font-medium text-brand-foreground shadow-md shadow-brand/25 transition hover:brightness-105 active:scale-[0.99]"
        >
          Sign in on the website
          <ArrowRightIcon className="h-4 w-4" />
        </button>
        <p className="mt-2.5 text-center text-[11px] leading-relaxed text-muted-foreground">
          This opens a new tab. Finish signing in there, then come back here and
          the popup will refresh automatically.
        </p>
      </div>
    </>
  )
}
