import type { AuthAdapter } from '../types'
import NoneAuthContext from './NoneAuthContext'

// The public review phase's adapter (ADR-113): no identity provider. The
// shared auth context says "signed out, no token"; `handle` is the route
// responder and nothing else; there are no sign-in or sign-up widgets (the
// proxy redirects those routes away before they render).
export const noneAdapter: AuthAdapter = {
  Provider: ({ children }) => <NoneAuthContext>{children}</NoneAuthContext>,
  // next/server loads on first use: client-side code and jsdom tests import
  // the adapter selector without it.
  handle: async (req, _event, respond) => {
    if (respond) return respond(req)
    const { NextResponse } = await import('next/server')
    return NextResponse.next()
  },
  SignInBody: () => null,
  SignUpBody: () => null,
}
