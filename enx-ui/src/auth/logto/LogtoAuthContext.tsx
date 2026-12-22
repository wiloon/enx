'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { redirectTo } from '@/lib/navigation'
import { subscribeToAuthChange } from '../authChange'
import { AuthContext, type AuthContextValue } from '../context'

type Session = { subject: string; name?: string; email?: string }

function RedirectToSignIn() {
  useEffect(() => redirectTo('/sign-in'), [])
  return null
}

export default function LogtoAuthContext({
  children,
}: {
  children: React.ReactNode
}) {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const current = useRef<Session | null>(null)
  const loggingOut = useRef(false)
  const pending = useRef<Promise<string | null> | null>(null)

  useEffect(() => {
    let active = true
    let refreshing = false
    let initial = true
    const refresh = async () => {
      if (refreshing || loggingOut.current || current.current) return
      refreshing = true
      try {
        const response = await fetch('/auth/logto/session', {
          cache: 'no-store',
        })
        const result = response.ok ? ((await response.json()) as Session) : null
        if (!active || loggingOut.current) return
        current.current = result?.subject ? result : null
        setSession(current.current)
      } catch {
        if (active && !loggingOut.current && initial) setSession(null)
      } finally {
        refreshing = false
        initial = false
      }
    }
    const unsubscribe = subscribeToAuthChange(() => void refresh())
    void refresh()
    return () => {
      active = false
      unsubscribe()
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
    if (loggingOut.current) return
    loggingOut.current = true
    current.current = null
    setSession(undefined)
    // Let an in-flight refresh finish writing its cookie before clearing it.
    await pending.current
    redirectTo('/auth/logto/sign-out')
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
      signIn: () => redirectTo('/sign-in'),
      logout,
      getToken,
      RedirectToSignIn,
    }),
    [session, logout, getToken]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
