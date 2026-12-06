/**
 * @jest-environment node
 */
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import { getAuthAdapter } from '..'

// The selector module also imports the Clerk adapter; the SDK stays out of
// these tests, which never select it.
jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))

// ADR-113: with no identity provider, `handle` is the route responder and
// nothing else.
const ORIGINAL = { ...process.env }

beforeEach(() => {
  process.env.EDITION = 'cn'
  process.env.AUTH_PROVIDER = 'none'
})

afterEach(() => {
  process.env = { ...ORIGINAL }
})

const req = () => new NextRequest('http://localhost/pricing')
const event = {} as NextFetchEvent

it('returns the response of the supplied responder', async () => {
  const response = NextResponse.json({ ok: true })
  const handled = await getAuthAdapter().handle(req(), event, () => response)
  expect(handled).toBe(response)
})

it('passes the request through when there is no responder', async () => {
  const handled = await getAuthAdapter().handle(req(), event)
  expect(handled?.headers.get('x-middleware-next')).toBe('1')
})
