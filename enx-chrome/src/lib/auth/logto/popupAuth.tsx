import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AuthContext } from '@/lib/auth/context'
import { usePopupActions } from '@/lib/auth/popupActions'
import type { AuthSessionView } from '@/lib/auth/types'
import type { AuthSessionUpdatedMessage } from '@/lib/messageContract'
import { sendToBackground } from '@/lib/messaging'

const initial: AuthSessionView = {
  isLoaded: false,
  isSignedIn: false,
  user: null,
  sessionId: null,
}

/** The worker owns the Logto session and all authorization operations. */
export function LogtoPopupAuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState(initial)
  const latest = useRef(initial)
  const revision = useRef(0)
  const confirmed = useRef(false)
  const { pending, failed, run, setFailed, settleObservation } =
    usePopupActions()
  const accept = useCallback((view: AuthSessionView) => {
    confirmed.current = !!view?.isLoaded && !view.observationFailed
    if (
      confirmed.current ||
      (view?.isLoaded && view.isSignedIn && !latest.current.isLoaded)
    ) {
      latest.current = view
      setSession(view)
    }
    return confirmed.current
  }, [])

  const observe = useCallback(
    () =>
      run('observe', async () => {
        const version = revision.current
        try {
          const view = await sendToBackground({ action: 'getAuthSession' })
          if (version === revision.current && !accept(view))
            throw new Error('Unconfirmed session')
        } catch (error) {
          if (version === revision.current) throw error
        }
      }),
    [accept, run]
  )

  useEffect(() => {
    let mounted = true
    const listener = (message: AuthSessionUpdatedMessage) => {
      if (!mounted || message.action !== 'authSessionUpdated') return
      revision.current++
      const previousSubject = latest.current.user?.id
      if (accept(message.session)) {
        const accountChanged = previousSubject !== latest.current.user?.id
        settleObservation(accountChanged)
        setFailed(previous =>
          previous === 'observe' || accountChanged ? null : previous
        )
      } else {
        settleObservation(false)
        setFailed('observe')
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    void observe()
    return () => {
      mounted = false
      // Invalidate every request from this mount, including the newest one.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      revision.current++
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [accept, observe, setFailed, settleObservation])

  const authorize = (action: 'signIn' | 'signOut') =>
    run(action, async () => {
      const version = revision.current
      const subject = latest.current.user?.id
      const result = await sendToBackground({
        action: action === 'signIn' ? 'openWebSignIn' : 'signOut',
      })
      if (version === revision.current) {
        if (result?.session) accept(result.session)
      } else if (subject !== latest.current.user?.id) {
        // A newer notification changed the account. The old action no longer applies.
        return
      }
      if (
        action === 'signOut' &&
        confirmed.current &&
        !latest.current.isSignedIn
      )
        return
      if (
        result?.success &&
        confirmed.current &&
        latest.current.isSignedIn &&
        action === 'signIn'
      )
        return
      if (result && !result.success && result.outcome === 'cancelled') return
      throw new Error('Authorization failed')
    })
  const signIn = () => authorize('signIn')
  const signOut = () => authorize('signOut')
  const retry =
    failed === 'signOut' ? signOut : failed === 'signIn' ? signIn : observe

  return (
    <AuthContext.Provider
      value={{
        ...session,
        pending,
        failed,
        signIn,
        signOut,
        retry,
        signInOnWebsite: false,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}
