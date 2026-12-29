import { readingPositionsEnabled } from '@/config/readingPositions'
import { checkAnchor, type ReadingAnchor } from '@/lib/readingPositions'
import { savedPageKey } from '@/lib/savedPagesStore'
import type { makeApiRequest } from './background'

const route = '/api/reading-positions'

export type ReadingPositionContext = Readonly<{
  owner: string
  current: () => boolean
}>

type BookPosition = { bookKey: string; anchor: ReadingAnchor }
type FailureCode =
  | 'disabled'
  | 'session-changed'
  | 'malformed'
  | 'unsupported'
  | 'feature_disabled'
  | 'network'
  | 'failed'
  | 'invalid-anchor'
  | 'sentence-too-large'
const failure = (code: FailureCode) => ({ ok: false as const, code })

const decodePosition = (bookKey: string, data: unknown) => {
  const position = (data as { position?: unknown } | null)?.position
  const checked = checkAnchor(bookKey, position)
  return checked.ok ? { position: checked.anchor } : null
}

export function createReadingPositionApi(request: typeof makeApiRequest) {
  const run = async <T>(
    context: ReadingPositionContext,
    endpoint: string,
    options: RequestInit,
    decode: (data: unknown) => T | null,
    retry = false
  ) => {
    const unavailable = () =>
      !readingPositionsEnabled()
        ? failure('disabled')
        : !context.owner || !context.current()
          ? failure('session-changed')
          : null
    const refused = unavailable()
    if (refused) return refused

    const response = await request(endpoint, options, {
      current: () => unavailable() === null,
      privateRequest: { owner: context.owner, route: 'reading-positions' },
      retry,
      gatewayRetry: false,
    })
    const fenced = unavailable()
    if (fenced) return fenced
    if (!response.success) {
      if (response.fenced) return failure('session-changed')
      if (response.status === 404) return failure('unsupported')
      if (response.status === 503 && response.code === 'feature_disabled')
        return failure('feature_disabled')
      if (response.networkError) return failure('network')
      return failure('failed')
    }
    const data = decode(response.data)
    return data === null ? failure('malformed') : { ok: true as const, ...data }
  }

  return {
    list: (context: ReadingPositionContext) =>
      run(
        context,
        route,
        { method: 'GET' },
        data => {
          const raw = (data as { positions?: unknown } | null)?.positions
          if (!Array.isArray(raw)) return null
          const positions: BookPosition[] = []
          for (const entry of raw) {
            const bookKey: unknown = entry?.bookKey
            if (typeof bookKey !== 'string') return null
            const checked = checkAnchor(bookKey, entry?.anchor)
            if (!checked.ok) return null
            positions.push({ bookKey, anchor: checked.anchor })
          }
          return { positions }
        },
        true
      ),
    resume: async (context: ReadingPositionContext, bookKey: string) => {
      if (savedPageKey(bookKey) !== bookKey) return failure('invalid-anchor')
      // A resume hit advances recency, so only a rejected credential can be replayed.
      return run(
        context,
        `${route}?bookKey=${encodeURIComponent(bookKey)}`,
        { method: 'GET' },
        data =>
          (data as { position?: unknown } | null)?.position === null
            ? { position: null }
            : decodePosition(bookKey, data)
      )
    },
    put: async (
      context: ReadingPositionContext,
      bookKey: string,
      anchor: ReadingAnchor
    ) => {
      const checked = checkAnchor(bookKey, anchor)
      if (!checked.ok) return failure(checked.code)
      return run(
        context,
        route,
        {
          method: 'PUT',
          body: JSON.stringify({ bookKey, anchor: checked.anchor }),
        },
        data => decodePosition(bookKey, data)
      )
    },
  }
}
