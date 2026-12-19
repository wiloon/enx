import { redirect } from 'next/navigation'
import type { AuthAdapter } from '../types'
import LogtoAuthContext from './LogtoAuthContext'

export const logtoAdapter: AuthAdapter = {
  Provider: ({ children }) => <LogtoAuthContext>{children}</LogtoAuthContext>,
  handle: async (req, _event, respond) => {
    if (respond) return respond(req)
    const { NextResponse } = await import('next/server')
    return NextResponse.next()
  },
  SignInBody: ({ forceRedirectUrl, redirectUrl }) => {
    const query = new URLSearchParams({
      redirect_url: forceRedirectUrl ?? redirectUrl ?? '/app',
    })
    redirect(`/auth/logto/sign-in?${query}`)
  },
  SignUpBody: () => redirect('/auth/logto/sign-up'),
}
