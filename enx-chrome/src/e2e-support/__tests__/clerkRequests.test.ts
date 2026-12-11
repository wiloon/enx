import { clerkFrontendHost } from '../../../e2e/clerk-publishable-key'
import { isClerkClientRequest } from '../../../e2e/clerk-requests'

// jscpd:ignore-start (twin of enx-ui/src/e2e-auth/clerk-requests.test.ts: the counter is a deliberate copy, so its test is too)
// 'frontend.example.clerk.test$' in base64, the shape of a Clerk key.
const KEY = `pk_test_${Buffer.from('frontend.example.clerk.test$').toString('base64')}`
const HOST = 'frontend.example.clerk.test'

describe('clerkFrontendHost', () => {
  it('decodes the frontend API host from the publishable key', () => {
    expect(clerkFrontendHost(KEY)).toBe(HOST)
  })

  it('prefers CLERK_PUBLISHABLE_KEY and otherwise decodes the dev key', () => {
    const saved = process.env.CLERK_PUBLISHABLE_KEY
    try {
      process.env.CLERK_PUBLISHABLE_KEY = KEY
      expect(clerkFrontendHost()).toBe(HOST)
      delete process.env.CLERK_PUBLISHABLE_KEY
      expect(clerkFrontendHost()).toMatch(/\.clerk\.accounts\.dev$/)
    } finally {
      if (saved === undefined) delete process.env.CLERK_PUBLISHABLE_KEY
      else process.env.CLERK_PUBLISHABLE_KEY = saved
    }
  })
})

describe('isClerkClientRequest', () => {
  it.each([
    ['GET', `https://${HOST}/v1/client`],
    ['GET', `https://${HOST}/v1/client?_clerk_js_version=x`],
  ])('counts %s %s', (method, url) => {
    expect(isClerkClientRequest(method, url, HOST)).toBe(true)
  })

  it.each([
    ['POST', `https://${HOST}/v1/client`],
    ['GET', 'https://other.example.test/v1/client'],
    ['GET', `https://${HOST}/v1/client/sessions`],
  ])('rejects %s %s', (method, url) => {
    expect(isClerkClientRequest(method, url, HOST)).toBe(false)
  })
})
// jscpd:ignore-end (end of the request counter test twin)
