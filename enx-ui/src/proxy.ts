import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import createMiddleware from 'next-intl/middleware'
import { getAuthAdapter } from '@/auth'
import { routingFor } from '@/i18n/routing'
import { apiProxyUrl, isApiPath } from '@/lib/apiProxy'
import { isCnDisabledPath, resolveEdition } from '@/lib/edition'
import {
  pinnedSentencesEnabled,
  readingPositionsEnabled,
  reviewEnabled,
  serverPopupStatsEnabled,
  serverReviewMode,
  serverUiLanguageConfig,
  themeSwitchEnabled,
} from '@/lib/runtimeEnv'
import {
  PATHNAME_HEADER,
  isLocalisedPath,
  redirectToOfferedLanguage,
  type UiLanguage,
} from '@/lib/uiLanguage'

// `/api/*` is relayed to the API named by API_BASE_URL, read on every request
// (see lib/apiProxy.ts for why this cannot be next.config.ts `rewrites()`).
// The API authenticates the Bearer token itself, so the auth adapter is not
// involved.
function relayToApi(req: NextRequest): NextResponse {
  const target = apiProxyUrl(
    req.nextUrl.pathname,
    req.nextUrl.search,
    process.env.API_BASE_URL
  )
  if (!target) {
    console.error('API_BASE_URL is not set; cannot relay', req.nextUrl.pathname)
    return NextResponse.json(
      { error: 'API_BASE_URL is not configured on this server' },
      { status: 500 }
    )
  }
  return NextResponse.rewrite(target)
}

// One next-intl handler per default language, chosen on each request so one
// image serves either deployment default (ADR-106 Decision 4).
const i18nHandlers: Partial<
  Record<UiLanguage, ReturnType<typeof createMiddleware>>
> = {}

function handleI18nRouting(req: NextRequest, defaultLanguage: UiLanguage) {
  const handler = (i18nHandlers[defaultLanguage] ??= createMiddleware(
    routingFor(defaultLanguage)
  ))
  return handler(req)
}

function deploymentPolicyResponse(policy: Record<string, boolean>) {
  return NextResponse.json(policy, {
    headers: { 'Cache-Control': 'no-store' },
  })
}

// Every other request goes to the auth adapter selected by AUTH_PROVIDER
// (ADR-036 Decision 3). No routes are protected server-side: the app layout
// gates signed-out visitors and enx-api verifies bearer tokens. A localised
// public page (lib/uiLanguage.ts) goes through next-intl's routing first,
// which the adapter runs and returns (ADR-096 Decision 6); any other page
// reaches the adapter with a responder that forwards the pathname.
//
// Next 16 renamed middleware.ts to proxy.ts (same role, Node.js runtime).
export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const { pathname } = req.nextUrl
  if (isApiPath(pathname)) return relayToApi(req)
  // Compatible extensions read deployment policy without a website session.
  if (pathname === '/theme-policy' && req.method === 'GET') {
    return deploymentPolicyResponse({
      themeSwitchEnabled: themeSwitchEnabled(),
    })
  }
  if (pathname === '/popup-policy' && req.method === 'GET') {
    return deploymentPolicyResponse({
      popupStatsEnabled: serverPopupStatsEnabled(),
    })
  }
  // The Logto SDK owns its local callback and session routes. They must not
  // enter the API relay, localization, or another provider's middleware.
  if (pathname.startsWith('/auth/logto/')) {
    return process.env.AUTH_PROVIDER === 'logto'
      ? NextResponse.next()
      : new NextResponse(null, { status: 404 })
  }
  // The China public review deployment serves none of the app, sign-in,
  // invite, hand-off, sample-reader or help routes (#1424). Redirect before
  // the auth adapter, so no widget or hand-off code runs for them.
  if (
    (serverReviewMode() && isCnDisabledPath(pathname)) ||
    (resolveEdition(process.env.EDITION) === 'cn' &&
      (pathname === '/billing' || pathname.startsWith('/billing/')))
  ) {
    const home = req.nextUrl.clone()
    home.pathname = '/'
    home.search = ''
    return NextResponse.redirect(home)
  }
  if (
    (pathname === '/reading-positions' && !readingPositionsEnabled()) ||
    (pathname === '/pinned-sentences' && !pinnedSentencesEnabled()) ||
    (pathname === '/review' && !reviewEnabled())
  ) {
    return new NextResponse(null, { status: 404 })
  }
  // An unavailable language goes to the default-language page (ADR-108).
  // The rollout is temporary, so use a 307.
  const { offered, defaultLanguage } = serverUiLanguageConfig()
  const redirect = redirectToOfferedLanguage(
    pathname,
    req.nextUrl.search,
    offered
  )
  if (redirect !== null) {
    return NextResponse.redirect(new URL(redirect, req.nextUrl.origin), 307)
  }
  if (isLocalisedPath(pathname)) {
    return getAuthAdapter().handle(req, event, (request) =>
      routeLocalised(request, defaultLanguage)
    )
  }
  return getAuthAdapter().handle(req, event, forwardPathname)
}

// Routes a localised public page through next-intl without the pathname header:
// that header belongs to the pages outside [locale], and a client-supplied
// value must not reach this page's request.
function routeLocalised(req: NextRequest, defaultLanguage: UiLanguage) {
  const headers = new Headers(req.headers)
  headers.delete(PATHNAME_HEADER)
  return handleI18nRouting(new NextRequest(req, { headers }), defaultLanguage)
}

// Hands the page the pathname it was asked for, replacing any value the client
// sent: the request config needs it to pick the UI language of a page outside
// [locale] (lib/uiLanguage.ts).
function forwardPathname(req: NextRequest): NextResponse {
  const headers = new Headers(req.headers)
  headers.set(PATHNAME_HEADER, req.nextUrl.pathname)
  return NextResponse.next({ request: { headers } })
}

export const config = {
  matcher: [
    // Skip Next internals and static files, unless found in search params
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
}
