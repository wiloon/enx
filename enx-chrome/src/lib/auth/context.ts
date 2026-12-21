import { createContext, useContext } from 'react'
import type { AuthAction } from '@/lib/auth/popupActions'
import type { AuthSessionView } from '@/lib/auth/types'

export type AuthContextValue = AuthSessionView & {
  signIn: () => Promise<void>
  signInOnWebsite: boolean
  pending: AuthAction | null
  failed: AuthAction | null
  retry: () => Promise<void>
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuthSession(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error(
      'useAuthSession must be used within the selected auth Provider'
    )
  }
  return value
}

export function useAuthSignOut(): () => Promise<void> {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error(
      'useAuthSignOut must be used within the selected auth Provider'
    )
  }
  return value.signOut
}
