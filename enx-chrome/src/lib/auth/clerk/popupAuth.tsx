import {
  ClerkProvider,
  useAuth,
  useClerk,
  useUser,
} from '@clerk/chrome-extension'
import { type ReactNode } from 'react'
import { usePopupActions } from '@/lib/auth/popupActions'
import { sendToBackground } from '@/lib/messaging'
import { sendRuntimeMessage } from '@/lib/extensionContext'
import { AuthContext } from '@/lib/auth/context'
import type { ClerkAuthConfig } from '@/lib/auth/config'
import type { AuthUser } from '@/lib/auth/types'

function toAuthUser(user: {
  id: string
  fullName: string | null
  username: string | null
  primaryEmailAddress?: { emailAddress: string } | null
}): AuthUser {
  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    primaryEmail: user.primaryEmailAddress?.emailAddress ?? null,
  }
}

function ClerkAuthBridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, user } = useUser()
  const { sessionId } = useAuth()
  const clerk = useClerk()

  const { pending, failed, run } = usePopupActions()
  const signIn = () =>
    run('signIn', async () => {
      const result = await sendToBackground({ action: 'openWebSignIn' })
      if (!result?.success && (!result || result.outcome !== 'cancelled'))
        throw new Error('Sign-in failed')
    })
  const signOut = () =>
    run('signOut', async () => {
      // The callback skips navigation that would reload popup.html.
      await clerk.signOut(() => {})
      await sendRuntimeMessage({ type: 'accountSignedOut' })
    })
  const value = {
    isLoaded,
    isSignedIn: Boolean(isSignedIn),
    user: isSignedIn && user ? toAuthUser(user) : null,
    sessionId: sessionId ?? null,
    signInOnWebsite: true,
    signIn,
    signOut,
    pending,
    failed,
    retry: failed === 'signOut' ? signOut : signIn,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function ClerkPopupAuthProvider({
  config,
  children,
}: {
  config: ClerkAuthConfig
  children?: ReactNode
}) {
  return (
    <ClerkProvider
      publishableKey={config.publishableKey}
      syncHost={config.syncHost}
      // Pick up a session change on the website without reopening the popup.
      __experimental_syncHostListener
      afterSignOutUrl="/popup.html"
    >
      <ClerkAuthBridge>{children}</ClerkAuthBridge>
    </ClerkProvider>
  )
}
