/**
 * @jest-environment node
 */
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import { getAuthAdapter } from '..'
import { withServerEnv } from '@/test/serverEnv'

// The selector module also imports the Clerk adapter; the SDK stays out of
// these tests, which never select it.
// jscpd:ignore-start (jest.mock is hoisted per file, and this node-environment file cannot merge with the jsdom noneAdapter.test.tsx)
jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))
// jscpd:ignore-end (only the two Clerk mocks are copied)

// ADR-113: with no identity provider, `handle` is the route responder and
// nothing else.
withServerEnv({ EDITION: 'cn', AUTH_PROVIDER: 'none' })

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
