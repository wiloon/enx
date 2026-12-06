/**
 * @jest-environment node
 */
import { NextRequest, type NextFetchEvent } from 'next/server'
import proxy from '../proxy'

const handle = jest.fn()

jest.mock('@/auth', () => ({
  getAuthAdapter: () => ({ handle: (...args: unknown[]) => handle(...args) }),
}))

const event = {} as NextFetchEvent

// #1424: the China public review deployment serves no app, sign-in, invite,
// extension hand-off, sample reader or help routes. They redirect to `/`
// before the auth adapter runs.
describe('proxy in the cn edition', () => {
  const savedEnv = { ...process.env }

  beforeEach(() => {
    handle.mockReset()
    handle.mockResolvedValue(new Response('adapter'))
    process.env = { ...savedEnv, EDITION: 'cn', AUTH_PROVIDER: 'none' }
  })

  afterAll(() => {
    process.env = savedEnv
  })

  it.each([
    '/app',
    '/billing/history',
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

  it('serves the public pages through the adapter', async () => {
    await proxy(new NextRequest('https://catglish.net/en/pricing'), event)
    expect(handle).toHaveBeenCalledTimes(1)
  })

  it('does not redirect /app in the global edition', async () => {
    delete process.env.EDITION
    delete process.env.AUTH_PROVIDER
    await proxy(new NextRequest('https://enx.example/app'), event)
    expect(handle).toHaveBeenCalledTimes(1)
  })
})
