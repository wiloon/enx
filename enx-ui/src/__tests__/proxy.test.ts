/**
 * @jest-environment node
 */
import { NextRequest, type NextFetchEvent } from 'next/server'
import proxy from '../proxy'
import { PATHNAME_HEADER } from '@/lib/uiLanguage'
import { withServerEnv } from '@/test/serverEnv'

const handle = jest.fn()

// proxy.ts delegates non-API requests to the selected auth adapter; the
// adapter itself is tested in src/auth/.
jest.mock('@/auth', () => ({
  getAuthAdapter: () => ({ handle: (...args: unknown[]) => handle(...args) }),
}))

const event = {} as NextFetchEvent

describe('proxy', () => {
  const savedEnv = { ...process.env }

  beforeEach(() => {
    handle.mockReset()
    process.env = { ...savedEnv }
    delete process.env.UI_DEFAULT_LANGUAGE
    delete process.env.UI_LANGUAGES
  })

  afterAll(() => {
    process.env = savedEnv
  })

  describe.each([
    {
      path: '/theme-policy',
      flag: 'ENX_THEME_SWITCH_ENABLED',
      otherFlag: 'ENX_POPUP_STATS_ENABLED',
      field: 'themeSwitchEnabled',
    },
    {
      path: '/popup-policy',
      flag: 'ENX_POPUP_STATS_ENABLED',
      otherFlag: 'ENX_THEME_SWITCH_ENABLED',
      field: 'popupStatsEnabled',
    },
  ])('public $path', ({ path, flag, otherFlag, field }) => {
    it.each([
      [undefined, false],
      ['', false],
      ['false', false],
      ['true', true],
      ['yes', false],
    ])('serves the policy for %j', async (setting, enabled) => {
      if (setting === undefined) delete process.env[flag]
      else process.env[flag] = setting
      process.env[otherFlag] = enabled ? 'false' : 'true'

      const res = await proxy(
        new NextRequest(`https://enx.example${path}`, {
          headers: { 'accept-language': 'zh' },
        }),
        event
      )

      if (!res) throw new Error('Expected a public HTTP response')
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(await res.json()).toEqual({ [field]: enabled })
      expect(handle).not.toHaveBeenCalled()
    })
  })

  it('rewrites /api/* to API_BASE_URL, keeping path and query', () => {
    process.env.API_BASE_URL = 'http://enx-api.enx.svc:8091/'

    const res = proxy(
      new NextRequest('https://enx.example/api/stats/overview?date=2026-09-20'),
      event
    ) as Response

    expect(res.headers.get('x-middleware-rewrite')).toBe(
      'http://enx-api.enx.svc:8091/api/stats/overview?date=2026-09-20'
    )
    expect(handle).not.toHaveBeenCalled()
  })

  it('returns a 500 JSON error for /api/* when API_BASE_URL is unset', async () => {
    delete process.env.API_BASE_URL
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = proxy(
      new NextRequest('https://enx.example/api/me'),
      event
    ) as Response

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({
      error: 'API_BASE_URL is not configured on this server',
    })
    expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    errorSpy.mockRestore()
  })

  it('returns the auth adapter’s async response for non-API paths', async () => {
    process.env.API_BASE_URL = 'http://enx-api.enx.svc:8091'
    const sentinel = new Response('adapter')
    handle.mockResolvedValue(sentinel)

    const req = new NextRequest('https://enx.example/app')
    await expect(proxy(req, event)).resolves.toBe(sentinel)
    expect(handle).toHaveBeenCalledWith(req, event, expect.any(Function))
  })

  it('does not treat /apiary as an API path', () => {
    process.env.API_BASE_URL = 'http://enx-api.enx.svc:8091'

    proxy(new NextRequest('https://enx.example/apiary'), event)
    expect(handle).toHaveBeenCalledTimes(1)
  })

  describe('localised public paths', () => {
    // Like Clerk: the adapter runs the page responder it is given and
    // returns its response.
    beforeEach(() => {
      handle.mockImplementation(
        (req: NextRequest, _event: unknown, respond?: Responder) =>
          respond ? respond(req) : new Response('adapter')
      )
    })

    type Responder = (req: NextRequest) => Response | Promise<Response>

    async function run(path: string, headers?: Record<string, string>) {
      const req = new NextRequest(`https://enx.example${path}`, { headers })
      const res = (await proxy(req, event)) as Response
      return { req, res }
    }

    it('serves /privacy as the English page, through the auth adapter', async () => {
      const { req, res } = await run('/privacy')

      expect(handle).toHaveBeenCalledWith(req, event, expect.any(Function))
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-rewrite')).toBe(
        'https://enx.example/en/privacy'
      )
    })

    it.each(['/zh/privacy', '/zh/terms', '/zh/refund'])(
      'serves %s as the Chinese page',
      async (path) => {
        const { res } = await run(path)

        expect(res.status).toBe(200)
        expect(res.headers.get('location')).toBeNull()
        const rewrite = res.headers.get('x-middleware-rewrite')
        if (rewrite) expect(new URL(rewrite).pathname).toBe(path)
      }
    )

    it('serves / as the English landing page and /zh as the Chinese one', async () => {
      const en = await run('/')
      expect(en.res.status).toBe(200)
      expect(en.res.headers.get('x-middleware-rewrite')).toBe(
        'https://enx.example/en'
      )

      const zh = await run('/zh')
      expect(zh.res.status).toBe(200)
      expect(zh.res.headers.get('location')).toBeNull()
    })

    it('redirects /en to /', async () => {
      const { res } = await run('/en')

      expect([307, 308]).toContain(res.status)
      expect(new URL(res.headers.get('location')!).pathname).toBe('/')
    })

    it('redirects /en/privacy to the unprefixed URL', async () => {
      const { res } = await run('/en/privacy')

      expect([307, 308]).toContain(res.status)
      expect(res.headers.get('location')).toBe('https://enx.example/privacy')
    })

    it('does not redirect a Chinese browser away from /privacy', async () => {
      const { res } = await run('/privacy', {
        'accept-language': 'zh-CN,zh;q=0.9',
      })

      expect(res.status).toBe(200)
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toBe(
        'https://enx.example/en/privacy'
      )
    })

    it('ignores a UI language choice cookie when routing a URL', async () => {
      const { res } = await run('/privacy', {
        cookie: 'catglish_ui_language=zh; NEXT_LOCALE=zh',
      })

      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('x-middleware-rewrite')).toBe(
        'https://enx.example/en/privacy'
      )
    })

    it('strips a pathname header supplied by the client', async () => {
      const { res } = await run('/privacy', { [PATHNAME_HEADER]: '/sign-in' })

      const overridden = res.headers.get('x-middleware-override-headers') ?? ''
      expect(overridden.split(',')).not.toContain(PATHNAME_HEADER)
      expect(
        res.headers.get(`x-middleware-request-${PATHNAME_HEADER}`)
      ).toBeNull()
    })

    it('sets no cookie when /zh/privacy is opened', async () => {
      const { res } = await run('/zh/privacy')

      expect(res.headers.get('set-cookie')).toBeNull()
    })

    describe.each(['en', ' en '])('with UI_LANGUAGES=%j', (setting) => {
      beforeEach(() => {
        process.env.UI_LANGUAGES = setting
      })

      it.each([
        ['/zh', '/'],
        ['/zh/pricing', '/pricing'],
        ['/zh/privacy', '/privacy'],
        ['/zh/terms', '/terms'],
        ['/zh/refund', '/refund'],
        ['/zh/data-sources', '/data-sources'],
      ])('sends %s to %s with a 307, keeping the query', async (from, to) => {
        const { res } = await run(`${from}?plan=pro&ref=a%20b`)

        expect(res.status).toBe(307)
        expect(res.headers.get('location')).toBe(
          `https://enx.example${to}?plan=pro&ref=a%20b`
        )
        expect(handle).not.toHaveBeenCalled()
      })

      it('sends /zh without a query to the bare English URL', async () => {
        const { res } = await run('/zh/pricing')

        expect(res.status).toBe(307)
        expect(res.headers.get('location')).toBe('https://enx.example/pricing')
      })

      it('still serves the English page', async () => {
        const { res } = await run('/pricing')

        expect(res.status).toBe(200)
        expect(res.headers.get('x-middleware-rewrite')).toBe(
          'https://enx.example/en/pricing'
        )
      })
    })

    it.each(['en,zh', undefined])(
      'keeps serving /zh/pricing with UI_LANGUAGES=%s',
      async (setting) => {
        if (setting === undefined) delete process.env.UI_LANGUAGES
        else process.env.UI_LANGUAGES = setting
        const { res } = await run('/zh/pricing?plan=pro')

        expect(res.status).toBe(200)
        expect(res.headers.get('location')).toBeNull()
      }
    )

    it('redirects an English pricing URL on a Chinese-only review site', async () => {
      process.env.EDITION = 'cn'
      process.env.AUTH_PROVIDER = 'none'
      process.env.UI_LANGUAGES = 'zh'
      process.env.UI_DEFAULT_LANGUAGE = 'zh'

      const { res } = await run('/en/pricing?ref=review', {
        cookie: 'catglish_ui_language=en',
      })

      expect(res.status).toBe(307)
      expect(res.headers.get('location')).toBe(
        'https://enx.example/pricing?ref=review'
      )
    })

    describe('with UI_DEFAULT_LANGUAGE=zh', () => {
      beforeEach(() => {
        process.env.UI_DEFAULT_LANGUAGE = 'zh'
      })

      it('serves unprefixed URLs as the Chinese pages', async () => {
        const home = await run('/')
        expect(home.res.status).toBe(200)
        expect(home.res.headers.get('x-middleware-rewrite')).toBe(
          'https://enx.example/zh'
        )
        const pricing = await run('/pricing')
        expect(pricing.res.headers.get('x-middleware-rewrite')).toBe(
          'https://enx.example/zh/pricing'
        )
      })

      it('serves /en/pricing as the English page with no redirect', async () => {
        const { res } = await run('/en/pricing')

        expect(res.status).toBe(200)
        expect(res.headers.get('location')).toBeNull()
        const rewrite = res.headers.get('x-middleware-rewrite')
        if (rewrite) expect(new URL(rewrite).pathname).toBe('/en/pricing')
      })

      it('redirects /zh to / and /zh/pricing to /pricing, keeping the query', async () => {
        const home = await run('/zh')
        expect([307, 308]).toContain(home.res.status)
        expect(new URL(home.res.headers.get('location')!).pathname).toBe('/')

        const pricing = await run('/zh/pricing?ref=x')
        expect([307, 308]).toContain(pricing.res.status)
        expect(pricing.res.headers.get('location')).toBe(
          'https://enx.example/pricing?ref=x'
        )
      })

      it('ignores the choice cookie and the browser language', async () => {
        const { res } = await run('/pricing', {
          cookie: 'catglish_ui_language=en',
          'accept-language': 'en-US',
        })

        expect(res.headers.get('location')).toBeNull()
        expect(res.headers.get('x-middleware-rewrite')).toBe(
          'https://enx.example/zh/pricing'
        )
      })
    })

    describe('with an invalid UI_DEFAULT_LANGUAGE', () => {
      it('routes like English and warns about the configuration', async () => {
        process.env.UI_DEFAULT_LANGUAGE = 'zh-CN'
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

        const privacy = await run('/privacy')
        expect(privacy.res.headers.get('x-middleware-rewrite')).toBe(
          'https://enx.example/en/privacy'
        )
        const zh = await run('/zh/privacy')
        expect(zh.res.status).toBe(200)
        expect(zh.res.headers.get('location')).toBeNull()
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('UI_DEFAULT_LANGUAGE')
        )
        warn.mockRestore()
      })
    })
  })

  describe('other pages', () => {
    // Like Clerk: the adapter runs the responder it is given.
    async function forwardedPathname(
      path: string,
      headers?: Record<string, string>
    ) {
      handle.mockImplementation(
        (
          req: NextRequest,
          _event: unknown,
          respond?: (r: NextRequest) => Response
        ) => (respond ? respond(req) : new Response('adapter'))
      )
      const req = new NextRequest(`https://enx.example${path}`, { headers })
      const res = (await proxy(req, event)) as Response
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
      const overridden = res.headers.get('x-middleware-override-headers') ?? ''
      expect(overridden.split(',')).toContain(PATHNAME_HEADER)
      return res.headers.get(`x-middleware-request-${PATHNAME_HEADER}`)
    }

    it.each([
      ['/welcome', '/welcome'],
      ['/welcome?src=install', '/welcome'],
      ['/sign-in?redirect_url=%2Fapp', '/sign-in'],
      ['/sign-in/factor-one', '/sign-in/factor-one'],
      ['/sign-up/verify-email-address', '/sign-up/verify-email-address'],
      ['/app', '/app'],
      ['/zh/help', '/zh/help'],
    ])(
      'forwards the pathname of %s through the auth adapter',
      async (url, pathname) => {
        expect(await forwardedPathname(url)).toBe(pathname)
      }
    )

    it('replaces a pathname header supplied by the client', async () => {
      expect(
        await forwardedPathname('/app', { [PATHNAME_HEADER]: '/welcome' })
      ).toBe('/app')
    })

    it('replaces a forged auth pathname on an English-only page', async () => {
      expect(
        await forwardedPathname('/help', { [PATHNAME_HEADER]: '/sign-in' })
      ).toBe('/help')
    })

    it('hands the request to the adapter with a responder', () => {
      const req = new NextRequest('https://enx.example/app')
      proxy(req, event)

      expect(handle).toHaveBeenCalledTimes(1)
      expect(handle).toHaveBeenCalledWith(req, event, expect.any(Function))
    })

    it('hands a signed-in request to the auth adapter with its session cookie', () => {
      const req = new NextRequest('https://enx.example/app', {
        headers: { cookie: '__session=signed-in-token' },
      })
      proxy(req, event)

      const [received] = handle.mock.calls[0] as [NextRequest]
      expect(received.cookies.get('__session')?.value).toBe('signed-in-token')
    })
  })
})

describe.each(['global', 'cn'])(
  'reading routes in the %s edition',
  (edition) => {
    withServerEnv({
      EDITION: edition,
      AUTH_PROVIDER: edition === 'cn' ? 'logto' : 'clerk',
    })

    beforeEach(() => {
      delete process.env.ENX_READING_POSITIONS_ENABLED
      delete process.env.ENX_PINNED_SENTENCES_ENABLED
    })

    it.each([undefined, '', 'false', 'TRUE', 'true'])(
      'gates /review with ENX_REVIEW_ENABLED=%j',
      async (value) => {
        if (value === undefined) delete process.env.ENX_REVIEW_ENABLED
        else process.env.ENX_REVIEW_ENABLED = value
        handle.mockReset().mockResolvedValue(new Response('adapter'))
        const res = await proxy(
          new NextRequest('https://enx.example/review'),
          event
        )
        expect(res?.status).toBe(value === 'true' ? 200 : 404)
        expect(handle).toHaveBeenCalledTimes(value === 'true' ? 1 : 0)
      }
    )

    it.each([
      [undefined, undefined, 404, 404],
      ['true', undefined, 200, 404],
      [undefined, 'true', 404, 200],
    ])(
      'routes independently with positions=%s and pins=%s',
      async (positions, pins, positionsStatus, pinsStatus) => {
        if (positions) process.env.ENX_READING_POSITIONS_ENABLED = positions
        if (pins) process.env.ENX_PINNED_SENTENCES_ENABLED = pins
        for (const [path, status] of [
          ['/reading-positions', positionsStatus],
          ['/pinned-sentences', pinsStatus],
        ] as const) {
          handle.mockReset().mockResolvedValue(new Response('adapter'))
          const response = await proxy(
            new NextRequest(`https://enx.example${path}`),
            event
          )
          expect(response?.status).toBe(status)
          expect(handle).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
        }
      }
    )
  }
)

// #1424: the China public review deployment serves no app, sign-in, invite,
// extension hand-off, sample reader or help routes. They redirect to `/`
// before the auth adapter runs.
describe('proxy in the cn edition', () => {
  withServerEnv({
    EDITION: 'cn',
    AUTH_PROVIDER: 'none',
    ENX_READING_POSITIONS_ENABLED: 'true',
    ENX_PINNED_SENTENCES_ENABLED: 'true',
    ENX_REVIEW_ENABLED: 'true',
  })

  beforeEach(() => {
    handle.mockReset()
    handle.mockResolvedValue(new Response('adapter'))
  })

  it.each([
    '/app',
    '/billing/history',
    '/reading-positions',
    '/pinned-sentences',
    '/review',
    '/welcome',
    '/sign-in',
    '/sign-in/factor-one',
    '/sign-up/verify',
    '/join/abc',
    '/invite/abc',
    '/extension/connected',
    '/reader/sample',
    '/help',
    '/help/install/offline',
  ])('redirects %s to / without running the auth adapter', async (path) => {
    const res = (await proxy(
      new NextRequest(`https://catglish.net${path}?x=1`),
      event
    )) as Response

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://catglish.net/')
    expect(handle).not.toHaveBeenCalled()
  })

  it.each([
    '/app',
    '/account',
    '/sign-in',
    '/help',
    '/reading-positions',
    '/review',
  ])('serves %s with Logto', async (path) => {
    process.env.AUTH_PROVIDER = 'logto'
    await proxy(new NextRequest(`https://catglish.net${path}`), event)
    expect(handle).toHaveBeenCalledTimes(1)
  })

  it('retains the billing restriction with Logto', async () => {
    process.env.AUTH_PROVIDER = 'logto'
    const res = await proxy(
      new NextRequest('https://catglish.net/billing/history'),
      event
    )
    expect(res?.headers.get('location')).toBe('https://catglish.net/')
  })

  it('serves the public pages through the adapter', async () => {
    await proxy(new NextRequest('https://catglish.net/en/pricing'), event)
    expect(handle).toHaveBeenCalledTimes(1)
  })

  it.each(['/app', '/account', '/sign-in', '/help', '/billing/history'])(
    'does not redirect %s in the global edition',
    async (path) => {
      delete process.env.EDITION
      delete process.env.AUTH_PROVIDER
      await proxy(new NextRequest(`https://enx.example${path}`), event)
      expect(handle).toHaveBeenCalledTimes(1)
    }
  )
})
