'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AuthContext, type AuthContextValue } from '../context'

type Session = { subject: string; name?: string; email?: string }

// Hosted authentication needs a top-level navigation, including when the
// local route redirects to the Logto origin.
function navigate(path: string) {
  window.location.assign(new URL(path, window.location.origin).href)
}

function RedirectToSignIn() {
  useEffect(() => navigate('/sign-in'), [])
  return null
}

export default function LogtoAuthContext({
  children,
}: {
  children: React.ReactNode
}) {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const current = useRef<Session | null>(null)
  const pending = useRef<Promise<string | null> | null>(null)

  useEffect(() => {
    let active = true
    fetch('/auth/logto/session', { cache: 'no-store' })
      .then(async (response) =>
        response.ok ? ((await response.json()) as Session) : null
      )
      .catch(() => null)
      .then((result) => {
        if (!active) return
        current.current = result?.subject ? result : null
        setSession(current.current)
      })
    return () => {
      active = false
    }
  }, [])

  const getToken = useCallback(async () => {
    const signedIn = current.current
    if (!signedIn) return null
    // Coalesce concurrent API calls so only one response can refresh the cookie.
    pending.current ??= fetch('/auth/logto/token', {
      method: 'POST',
      cache: 'no-store',
    })
      .then(async (response) =>
        response.ok ? ((await response.json()).token as string) : null
      )
      .catch(() => null)
      .finally(() => {
        pending.current = null
      })
    const token = await pending.current
    return current.current === signedIn ? token : null
  }, [])

  const logout = useCallback(async () => {
    current.current = null
    setSession(null)
    // Let an in-flight refresh finish writing its cookie before clearing it.
    await pending.current
    navigate('/auth/logto/sign-out')
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      isLoaded: session !== undefined,
      isSignedIn: Boolean(session),
      subject: session?.subject ?? null,
      user: session
        ? {
            username: session.name || `user-${session.subject.slice(0, 8)}`,
            email: session.email ?? '',
            status: 'active',
            isLoggedIn: true,
          }
        : null,
      signIn: () => navigate('/sign-in'),
      logout,
      getToken,
      RedirectToSignIn,
    }),
    [session, logout, getToken]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
