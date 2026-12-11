// enx-ui's binding of the shared Sentry event filter (ADR-117). The Sentry
// client and server configs pass these two exports to Sentry.init.

import { sanitizePageUrl } from '../pageUrl'
import { createEventFilter, type RouteMask } from './eventFilter'

// A path segment that is a value; `[token]` route names are left alone.
const SEG = '/(?![\\[])[^/]+'

function mask(
  prefix: string,
  segments: number,
  replacement: string
): RouteMask {
  return {
    pattern: new RegExp(`^${prefix}(?:${SEG}){${segments}}`),
    replacement,
  }
}

export const ENX_ROUTE_MASKS: RouteMask[] = [
  mask('/join', 1, '/join/:token'),
  mask('/invite', 1, '/invite/:code'),
  mask('/api/beta/invites', 1, '/api/beta/invites/:token'),
  mask('/api/me/words', 1, '/api/me/words/:word'),
  mask('/api/admin/words', 1, '/api/admin/words/:word'),
  mask('/api/admin/ecdict', 1, '/api/admin/ecdict/:word'),
  mask('/api/admin/ai-candidates', 2, '/api/admin/ai-candidates/:word/:action'),
]

const NEXT_STATIC = /^\/_next\/static\/[^?#]*/

// Frames keep `app:///…` paths and our own `/_next/static/…` files.
export function enxFrameFilename(filename: string): string | null {
  if (filename.startsWith('app:///')) return filename.split(/[?#]/)[0]
  const own = NEXT_STATIC.exec(filename)
  if (own) return own[0]
  let url: URL
  try {
    url = new URL(filename)
  } catch {
    return null
  }
  const origin = (globalThis as { location?: { origin?: string } }).location
    ?.origin
  if (!origin || url.origin !== origin) return null
  return NEXT_STATIC.test(url.pathname) ? `${url.origin}${url.pathname}` : null
}

export const { beforeSend, beforeBreadcrumb } = createEventFilter({
  sanitizeUrl: sanitizePageUrl,
  routeMasks: ENX_ROUTE_MASKS,
  frameFilename: enxFrameFilename,
  extraExceptionTypes: ['ChunkLoadError', 'AbortError'],
})
