import {
  createElement,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { AuthContext } from '@/lib/auth/context'

export const fakePopupActions = {
  signOut: async () => {},
  signIn: async () => {},
  retry: async () => {},
  signInOnWebsite: true,
  pending: null,
  failed: null,
}

export function makeUser(subject: string) {
  return {
    id: subject,
    fullName: `Name ${subject}`,
    username: `handle-${subject}`,
    primaryEmail: `${subject}@example.com`,
  }
}

export const harness = {
  user: makeUser('user-a'),
  listeners: new Set<() => void>(),
  selectPopupAuth: null as jest.Mock | null,
}

export function FakeAuthProvider({ children }: { children: ReactNode }) {
  const user = useSyncExternalStore(
    listener => {
      harness.listeners.add(listener)
      return () => harness.listeners.delete(listener)
    },
    () => harness.user
  )
  const value = useMemo(
    () => ({
      isLoaded: true,
      isSignedIn: true,
      user,
      sessionId: `sess-${user.id}`,
      ...fakePopupActions,
    }),
    [user]
  )
  return createElement(AuthContext.Provider, { value }, children)
}
