import LogtoClient, { getAccessToken } from '@logto/next/server-actions'
import { NextRequest, NextResponse } from 'next/server'
import {
  resolveLogtoConfig,
  resolveLogtoWeChatIdpName,
} from '@/lib/authProvider'
import { resolveEdition } from '@/lib/edition'

const headers = { 'Cache-Control': 'no-store' }
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers })
const redirect = (url: string) => NextResponse.redirect(url, { headers })
const unavailable = () => json({ error: 'Not found' }, 404)

type RouteContext = { params: Promise<{ action: string }> }

function destination(baseUrl: string, input: string | null) {
  if (
    input?.startsWith('/') &&
    !input.startsWith('//') &&
    !input.includes('\\')
  ) {
    const url = new URL(input, baseUrl)
    if (url.origin === baseUrl) return url.href
  }
  return `${baseUrl}/app`
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const authProvider = process.env.AUTH_PROVIDER
  if (authProvider !== 'logto') return unavailable()
  const { action } = await params
  const config = resolveLogtoConfig(process.env)
  const client = new LogtoClient(config)
  const callbackUri = `${config.baseUrl}/auth/logto/callback`
  try {
    switch (action) {
      case 'sign-in':
      case 'sign-up': {
        const wechatIdpName = resolveLogtoWeChatIdpName(
          process.env,
          resolveEdition(process.env.EDITION),
          authProvider
        )
        const { url } = await client.handleSignIn({
          redirectUri: callbackUri,
          postRedirectUri: destination(
            config.baseUrl,
            request.nextUrl.searchParams.get('redirect_url')
          ),
          interactionMode: action === 'sign-up' ? 'signUp' : 'signIn',
          ...(wechatIdpName
            ? { directSignIn: { method: 'social', target: wechatIdpName } }
            : {}),
        })
        return redirect(url)
      }
      case 'callback': {
        const target = await client.handleSignInCallback(
          callbackUri + request.nextUrl.search
        )
        const url = target ? new URL(target, config.baseUrl) : null
        return redirect(
          url?.origin === config.baseUrl ? url.href : `${config.baseUrl}/app`
        )
      }
      case 'session': {
        const { isAuthenticated, claims } = await client.getLogtoContext()
        return json(
          isAuthenticated && claims
            ? { subject: claims.sub, name: claims.name, email: claims.email }
            : { subject: null }
        )
      }
      case 'sign-out':
        return redirect(await client.handleSignOut(`${config.baseUrl}/`))
      default:
        return unavailable()
    }
  } catch {
    if (action === 'sign-out') return redirect(`${config.baseUrl}/`)
    return json({ error: 'Authentication failed' }, 400)
  }
}

export async function POST(_request: NextRequest, { params }: RouteContext) {
  if (
    process.env.AUTH_PROVIDER !== 'logto' ||
    (await params).action !== 'token'
  )
    return unavailable()
  const config = resolveLogtoConfig(process.env)
  try {
    // The SDK writes any renewed session cookie inside this route handler.
    const token = await getAccessToken(config, config.resources[0])
    return json({ token })
  } catch {
    return json({ error: 'Authentication required' }, 401)
  }
}
