import { readFileSync } from 'fs'
import { join } from 'path'

import { beforeBreadcrumb, beforeSend } from '../enxFilter'

const MARKER = 'enx-secret-phrase'
const ORIGIN = window.location.origin

type Ev = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

function fixture(overrides: Ev = {}): Ev {
  return {
    event_id: 'abc',
    platform: 'javascript',
    release: 'v1.2.3',
    environment: 'production',
    server_name: MARKER,
    message: MARKER,
    logentry: { message: MARKER, params: [MARKER] },
    transaction: `/join/${MARKER}`,
    unknown_field: MARKER,
    extra: { note: MARKER },
    breadcrumbs: [{ message: MARKER }],
    modules: { [MARKER]: '1' },
    sdk: { name: 'sentry.javascript.nextjs', version: '11', extra: MARKER },
    user: { id: 'u1', email: `${MARKER}@x.com`, ip_address: '1.2.3.4' },
    request: {
      url: `https://catglish.com/page?q=${MARKER}#${MARKER}`,
      method: 'GET',
      headers: { cookie: MARKER },
      cookies: { a: MARKER },
      data: MARKER,
      query_string: `q=${MARKER}`,
      env: { A: MARKER },
    },
    contexts: {
      browser: { name: 'Chrome', version: '130', title: MARKER },
      os: { name: MARKER },
      device: { model: MARKER },
      page: { title: MARKER },
    },
    tags: { title: MARKER, release_channel: 'beta' },
    exception: {
      values: [
        {
          type: MARKER,
          value: `bad ${MARKER}`,
          mechanism: { type: 'onerror', handled: false, data: MARKER },
          stacktrace: {
            frames: [
              {
                filename: 'app:///_next/static/chunks/a.js',
                function: MARKER,
                vars: { a: MARKER },
                context_line: MARKER,
                pre_context: [MARKER],
                post_context: [MARKER],
                module: MARKER,
                abs_path: MARKER,
                lineno: 3,
                colno: 4,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
    ...overrides,
  }
}

const send = (overrides: Ev = {}): Ev => beforeSend(fixture(overrides))
const exceptionOf = (type: string): Ev =>
  send({ exception: { values: [{ type, value: MARKER }] } }).exception.values[0]

describe('enx Sentry beforeSend', () => {
  it('leaves no marker anywhere in the event', () => {
    expect(JSON.stringify(send())).not.toContain(MARKER)
  })

  it('replaces every message with a fixed string', () => {
    const event = send()
    expect(event.exception.values[0].value).toBe('error message removed')
    expect(event.message).toBe('error message removed')
    expect(event.logentry).toEqual({ message: 'error message removed' })
  })

  it('keeps types from the closed list and turns others into Error', () => {
    expect(exceptionOf(MARKER).type).toBe('Error')
    expect(exceptionOf('TypeError').type).toBe('TypeError')
    expect(exceptionOf('ChunkLoadError').type).toBe('ChunkLoadError')
    expect(exceptionOf('AbortError').type).toBe('AbortError')
    expect(exceptionOf('UnhandledRejection').type).toBe('UnhandledRejection')
  })

  it('keeps only type and handled of the mechanism', () => {
    expect(send().exception.values[0].mechanism).toEqual({
      type: 'onerror',
      handled: false,
    })
  })

  it('keeps only filename, lineno, colno and in_app of a frame', () => {
    expect(send().exception.values[0].stacktrace.frames).toEqual([
      {
        filename: 'app:///_next/static/chunks/a.js',
        lineno: 3,
        colno: 4,
        in_app: true,
      },
    ])
  })

  it.each([
    [
      `${ORIGIN}/_next/static/chunks/a.js?v=1#x`,
      `${ORIGIN}/_next/static/chunks/a.js`,
    ],
    ['https://cdn.evil.com/_next/static/a.js', undefined],
    ['/_next/static/chunks/b.js', '/_next/static/chunks/b.js'],
    ['https://cdn.evil.com/script.js', undefined],
    ['chrome-extension://abc/content.js', undefined],
  ])('frame filename %s -> %s', (filename, expected) => {
    const event = send({
      exception: {
        values: [
          { type: 'Error', stacktrace: { frames: [{ filename, lineno: 1 }] } },
        ],
      },
    })
    const frame = event.exception.values[0].stacktrace.frames[0]
    expect(frame.filename).toBe(expected)
    expect(frame.lineno).toBe(1)
  })

  it('drops os and device contexts and titles', () => {
    const event = send()
    expect(event.contexts).toEqual({
      browser: { name: 'Chrome', version: '130' },
    })
    expect(event.tags).toEqual({ release_channel: 'beta' })
  })

  it('keeps release, environment, platform and sdk', () => {
    const event = send()
    expect(event).toMatchObject({
      release: 'v1.2.3',
      environment: 'production',
      platform: 'javascript',
      sdk: { name: 'sentry.javascript.nextjs', version: '11' },
    })
  })

  it('keeps only the cleaned url and method of the request', () => {
    expect(send().request).toEqual({
      url: 'https://catglish.com/page',
      method: 'GET',
    })
  })

  it('removes a request url the sanitiser rejects', () => {
    expect(
      send({ request: { url: 'file:///etc/passwd' } }).request
    ).toBeUndefined()
  })

  it.each([
    ['/join/abc', '/join/:token'],
    ['/invite/abc', '/invite/:code'],
    ['/api/beta/invites/abc', '/api/beta/invites/:token'],
    ['/api/beta/invites/abc/claim', '/api/beta/invites/:token/claim'],
    ['/api/me/words/hello', '/api/me/words/:word'],
    ['/api/me/words/hello/known', '/api/me/words/:word/known'],
    ['/api/admin/words/hello', '/api/admin/words/:word'],
    ['/api/admin/words/hello/x', '/api/admin/words/:word/x'],
    ['/api/admin/ecdict/hello', '/api/admin/ecdict/:word'],
    [
      '/api/admin/ai-candidates/hello/approve',
      '/api/admin/ai-candidates/:word/:action',
    ],
  ])('masks the route %s', (path, masked) => {
    const event = send({
      request: { url: `https://catglish.com${path}` },
      transaction: path,
    })
    expect(event.request.url).toBe(`https://catglish.com${masked}`)
    expect(event.transaction).toBe(masked)
  })

  it('keeps a bracketed route name as it is', () => {
    expect(send({ transaction: '/join/[token]' }).transaction).toBe(
      '/join/[token]'
    )
  })

  it('strips a leading method from a server transaction', () => {
    expect(send({ transaction: 'GET /join/[token]' }).transaction).toBe(
      '/join/[token]'
    )
    expect(send({ transaction: `GET /join/${MARKER}` }).transaction).toBe(
      '/join/:token'
    )
  })

  it('drops the query and fragment of a transaction', () => {
    expect(
      send({ transaction: `/pricing?x=${MARKER}#${MARKER}` }).transaction
    ).toBe('/pricing')
  })

  it.each(['', MARKER, '//evil.com/x', 'http://'])(
    'omits the unparseable transaction %j',
    (transaction) => {
      expect(send({ transaction }).transaction).toBeUndefined()
    }
  )

  it('keeps only the id of the user', () => {
    expect(send().user).toEqual({ id: 'u1' })
    expect(send({ user: { email: 'a@b.c' } }).user).toBeUndefined()
  })
})

describe('enx Sentry beforeBreadcrumb', () => {
  it.each(['console', 'ui.click', 'navigation', 'fetch'])(
    'drops %s breadcrumbs',
    (category) => {
      const hook = beforeBreadcrumb as (breadcrumb: Ev) => null
      expect(hook({ category, message: MARKER })).toBeNull()
    }
  )
})

describe('eventFilter.ts', () => {
  it('imports nothing from the app or from @sentry', () => {
    const source = readFileSync(join(__dirname, '..', 'eventFilter.ts'), 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toMatch(/require\(|from\s+['"]|import\(/)
  })
})
