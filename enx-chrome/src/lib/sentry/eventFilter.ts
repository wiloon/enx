// enx-ui/src/lib/sentry/eventFilter.ts is the original of this file; change both together.

// The one privacy policy for Sentry events (ADR-117 Decisions 3 and 5): a
// filter that turns any event into one that carries no user content. Every
// string that survives is fixed, from a closed list, or a cleaned URL.
//
// This file is meant to be copied into enx-chrome. Everything app-specific
// arrives as a parameter; it imports nothing from the app and no @sentry
// runtime code.

const REMOVED_MESSAGE = 'error message removed'
const PLACEHOLDER_BASE = 'https://placeholder.invalid'

const BASE_EXCEPTION_TYPES = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'EvalError',
  'URIError',
  'AggregateError',
  'DOMException',
  'UnhandledRejection',
]

export interface RouteMask {
  /** Matches the start of a URL path; the rest of the path is kept. */
  pattern: RegExp
  replacement: string
}

export interface EventFilterOptions {
  /** Cleans an absolute page URL; null removes it. */
  sanitizeUrl: (raw: string) => string | null
  routeMasks: RouteMask[]
  /** Returns the filename a stack frame may keep, or null to drop it. */
  frameFilename: (filename: string) => string | null
  /** Code-identifier error names this app throws, kept as exception types. */
  extraExceptionTypes?: string[]
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pick(source: Json, keys: string[]): Json {
  const out: Json = {}
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

function onlyPrimitives(source: unknown, keys: string[]): Json | undefined {
  if (!isObject(source)) return undefined
  const out: Json = {}
  for (const key of keys) {
    const value = source[key]
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function createEventFilter(options: EventFilterOptions) {
  const exceptionTypes = new Set([
    ...BASE_EXCEPTION_TYPES,
    ...(options.extraExceptionTypes ?? []),
  ])

  // Route parameters written in brackets (`/join/[token]`) are route names,
  // not values, so the masks never rewrite them.
  function maskPath(path: string): string {
    for (const { pattern, replacement } of options.routeMasks) {
      const match = pattern.exec(path)
      if (match) return replacement + path.slice(match[0].length)
    }
    return path
  }

  function cleanUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const sanitized = options.sanitizeUrl(raw)
    if (!sanitized) return null
    let url: URL
    try {
      url = new URL(sanitized)
    } catch {
      return null
    }
    return `${url.origin}${maskPath(url.pathname)}`
  }

  function cleanTransaction(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined
    // Server transactions may start with the method: "GET /join/[token]".
    const path = raw.replace(/^[A-Z]+ (?=\/)/, '')
    if (!path.startsWith('/') || path.startsWith('//')) return undefined
    let resolved: string | null
    try {
      resolved = options.sanitizeUrl(new URL(path, PLACEHOLDER_BASE).href)
    } catch {
      return undefined
    }
    if (!resolved) return undefined
    try {
      return maskPath(new URL(resolved).pathname)
    } catch {
      return undefined
    }
  }

  function cleanFrame(frame: unknown): Json | null {
    if (!isObject(frame)) return null
    const out = pick(frame, ['lineno', 'colno', 'in_app'])
    if (typeof frame.filename === 'string') {
      const filename = options.frameFilename(frame.filename)
      if (filename) out.filename = filename
    }
    return out
  }

  function cleanException(exception: unknown): Json | undefined {
    if (!isObject(exception) || !Array.isArray(exception.values)) {
      return undefined
    }
    const values = exception.values.filter(isObject).map((entry) => {
      const out: Json = {
        type:
          typeof entry.type === 'string' && exceptionTypes.has(entry.type)
            ? entry.type
            : 'Error',
        value: REMOVED_MESSAGE,
      }
      if (isObject(entry.mechanism)) {
        out.mechanism = pick(entry.mechanism, ['type', 'handled'])
      }
      const frames =
        isObject(entry.stacktrace) && Array.isArray(entry.stacktrace.frames)
          ? entry.stacktrace.frames
          : undefined
      if (frames) {
        out.stacktrace = {
          frames: frames
            .map(cleanFrame)
            .filter((frame): frame is Json => frame !== null),
        }
      }
      return out
    })
    return { values }
  }

  function cleanContexts(contexts: unknown): Json | undefined {
    if (!isObject(contexts)) return undefined
    const out: Json = {}
    const browser = onlyPrimitives(contexts.browser, ['name', 'version'])
    if (browser) out.browser = browser
    const runtime = onlyPrimitives(contexts.runtime, ['name', 'version'])
    if (runtime) out.runtime = runtime
    const trace = onlyPrimitives(contexts.trace, [
      'trace_id',
      'span_id',
      'parent_span_id',
    ])
    if (trace) out.trace = trace
    return Object.keys(out).length > 0 ? out : undefined
  }

  function cleanTags(tags: unknown): Json | undefined {
    if (!isObject(tags)) return undefined
    const out: Json = {}
    for (const [key, value] of Object.entries(tags)) {
      if (/^(title|url)$/i.test(key)) continue
      if (typeof value === 'string' || typeof value === 'number') {
        out[key] = value
      }
    }
    return out
  }

  function cleanRequest(request: unknown): Json | undefined {
    if (!isObject(request)) return undefined
    const out: Json = {}
    const url = cleanUrl(request.url)
    if (url) out.url = url
    if (typeof request.method === 'string') out.method = request.method
    return Object.keys(out).length > 0 ? out : undefined
  }

  function beforeSend<E extends object>(event: E): E {
    const source = event as Json
    const out: Json = pick(source, [
      'event_id',
      'type',
      'timestamp',
      'start_timestamp',
      'platform',
      'level',
      'release',
      'dist',
      'environment',
    ])
    if (isObject(source.sdk)) {
      out.sdk = onlyPrimitives(source.sdk, ['name', 'version'])
    }
    if (source.message !== undefined) out.message = REMOVED_MESSAGE
    if (source.logentry !== undefined) {
      out.logentry = { message: REMOVED_MESSAGE }
    }
    const exception = cleanException(source.exception)
    if (exception) out.exception = exception
    const transaction = cleanTransaction(source.transaction)
    if (transaction) out.transaction = transaction
    const request = cleanRequest(source.request)
    if (request) out.request = request
    const contexts = cleanContexts(source.contexts)
    if (contexts) out.contexts = contexts
    const tags = cleanTags(source.tags)
    if (tags) out.tags = tags
    if (isObject(source.user) && source.user.id != null) {
      out.user = { id: String(source.user.id) }
    }
    return out as unknown as E
  }

  // Breadcrumbs carry console output, clicked text and URLs: none is sent.
  function beforeBreadcrumb(): null {
    return null
  }

  return { beforeSend, beforeBreadcrumb }
}
