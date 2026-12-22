'use client'

import {
  RedirectToSignIn,
  useAuth as useClerkAuth,
  useClerk,
  useUser,
} from '@clerk/nextjs'
import { useEffect, useRef } from 'react'
import { subscribeToAuthChange } from '../authChange'
import { AuthContext, type AuthContextValue } from '../context'

// Fills the provider-neutral auth context from Clerk's hooks (ADR-015).
// Session tokens, refresh and the OAuth callback exchange stay Clerk's job.
export default function ClerkAuthContext({
  children,
}: {
  children: React.ReactNode
}) {
  const { isLoaded, isSignedIn, getToken } = useClerkAuth()
  const { user: clerkUser } = useUser()
  const clerk = useClerk()

  const loggingOut = useRef(false)
  useEffect(() => {
    if (!isLoaded || isSignedIn) return
    let active = true
    let pending = false
    const refresh = async () => {
      if (pending || loggingOut.current || !clerk.client) return
      pending = true
      try {
        const client = await clerk.client.reload()
        if (!active || loggingOut.current || clerk.session) return
        const session = client.sessions.find(
          (candidate) =>
            candidate.id === client.lastActiveSessionId &&
            candidate.status === 'active'
        )
        if (session) await clerk.setActive({ session: session.id })
      } catch {
        // A later focus or hint can retry a transient provider failure.
      } finally {
        pending = false
      }
    }
    const unsubscribe = subscribeToAuthChange(() => void refresh())
    return () => {
      active = false
      unsubscribe()
    }
  }, [clerk, isLoaded, isSignedIn])

  const value: AuthContextValue = {
    isLoaded,
    isSignedIn: Boolean(isSignedIn),
    user: clerkUser
      ? {
          username:
            clerkUser.fullName ||
            clerkUser.username ||
            clerkUser.primaryEmailAddress?.emailAddress ||
            'user',
          email: clerkUser.primaryEmailAddress?.emailAddress ?? '',
          status: 'active',
          isLoggedIn: true,
        }
      : null,
    subject: isSignedIn && clerkUser ? clerkUser.id : null,
    signIn: () => clerk.redirectToSignIn(),
    logout: () => {
      loggingOut.current = true
      return clerk.signOut({ redirectUrl: '/' })
    },
    getToken: () => getToken(),
    RedirectToSignIn,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
