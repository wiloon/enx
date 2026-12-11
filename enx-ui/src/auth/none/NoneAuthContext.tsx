'use client'

import { AuthContext, type AuthContextValue } from '../context'

// The neutral signed-out context (ADR-036 Decision 3, ADR-113): always
// loaded, never signed in, never a token. Module-level so consumers' effects
// keyed on the context value stay stable.
const value: AuthContextValue = {
  isLoaded: true,
  isSignedIn: false,
  user: null,
  subject: null,
  signIn: () => undefined,
  logout: () => undefined,
  getToken: async () => null,
  RedirectToSignIn: () => null,
}

export default function NoneAuthContext({
  children,
}: {
  children: React.ReactNode
}) {
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
