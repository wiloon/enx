import { useAuthSession } from '@/lib/auth'
import { errorAtom } from '@/store/atoms'
import { useAtom } from 'jotai'
import { useEffect, type ReactNode } from 'react'
import {
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/outline'

interface LoginProps {
  onLoginSuccess?: () => void
  /** Rendered once the user is signed in. */
  children?: ReactNode
  /** ADR-095: above the sign-in card in anonymous mode (e.g. LearningModeCard). */
  beforeSignIn?: ReactNode
  learningAccessLoading?: boolean
}

/**
 * Auth gate for the popup. Shows a loading placeholder, then either the
 * sign-in card (signed out) or `children` (signed in).
 */
export default function Login({
  onLoginSuccess,
  children,
  beforeSignIn,
  learningAccessLoading = false,
}: LoginProps) {
  const {
    isLoaded,
    isSignedIn,
    pending,
    failed,
    retry,
    signIn,
    signInOnWebsite,
  } = useAuthSession()
  const [error] = useAtom(errorAtom)

  useEffect(() => {
    if (isLoaded && isSignedIn) {
      onLoginSuccess?.()
    }
  }, [isLoaded, isSignedIn, onLoginSuccess])

  const authError = failed && (
    <div
      role="alert"
      className="mx-4 my-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      {failed === 'observe'
        ? "Couldn't check your session."
        : failed === 'signIn'
          ? "Couldn't sign in."
          : "Couldn't sign out."}
      <button
        type="button"
        disabled={!!pending}
        onClick={() => void retry()}
        className="ml-2 rounded underline focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
      >
        Retry
      </button>
    </div>
  )

  if (!isLoaded || (!isSignedIn && learningAccessLoading)) {
    if (failed) return authError
    return (
      <div className="flex items-center justify-center gap-2 px-4 py-12 text-sm text-muted-foreground">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-muted-foreground" />
        {pending === 'signOut' ? 'Signing out…' : 'Loading…'}
      </div>
    )
  }

  if (isSignedIn) {
    return (
      <>
        {authError}
        {children}
      </>
    )
  }

  return (
    <>
      {beforeSignIn}
      {authError}
      <section aria-labelledby="popup-sign-in-heading" className="px-4 py-3">
        <div className="flex flex-col items-center text-center">
          <h2
            id="popup-sign-in-heading"
            className="text-base font-semibold text-foreground"
          >
            {beforeSignIn ? 'Unlock more features' : 'Sign in to Catglish'}
          </h2>
          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
            {beforeSignIn
              ? 'Save words, track your progress, and get AI explanations.'
              : 'Sign in to continue reading with Catglish.'}
          </p>
        </div>

        {error && (
          <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={() => void signIn()}
          disabled={!!pending}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground shadow-sm transition hover:brightness-105 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50"
        >
          {pending === 'signIn' ? 'Signing in…' : 'Sign in'}
          {signInOnWebsite ? (
            <ArrowTopRightOnSquareIcon
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
            />
          ) : (
            <ArrowRightIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
          )}
        </button>
        {signInOnWebsite && (
          <p className="mt-1.5 text-center text-[0.6875rem] leading-relaxed text-muted-foreground">
            Opens in a new tab. Reopen this popup after signing in.
          </p>
        )}
      </section>
    </>
  )
}
