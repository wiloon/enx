/** @jest-environment node */
import { loginAvailableFrom } from '../../e2e/login-credentials'

const full = { CLERK_SECRET_KEY: 'sk_test_x', E2E_CLERK_USER_EMAIL: 'a@b.c' }

describe('loginAvailableFrom', () => {
  it('is true with both the secret key and the email', () => {
    expect(loginAvailableFrom(full)).toBe(true)
  })

  it.each([
    ['email missing', { CLERK_SECRET_KEY: 'sk_test_x' }],
    ['email empty', { ...full, E2E_CLERK_USER_EMAIL: '' }],
    ['secret key missing', { E2E_CLERK_USER_EMAIL: 'a@b.c' }],
    ['secret key empty', { ...full, CLERK_SECRET_KEY: '' }],
  ])('is false with %s', (_name, env) => {
    expect(loginAvailableFrom(env)).toBe(false)
  })
})

describe('skipWithoutLogin, called as the signed-in describes call it', () => {
  function load(env: Record<string, string | undefined>) {
    let mod: typeof import('../../e2e/auth-state') | undefined
    jest.isolateModules(() => {
      jest.doMock('../../e2e/login-credentials', () => {
        const actual = jest.requireActual('../../e2e/login-credentials')
        return { ...actual, loginAvailable: actual.loginAvailableFrom(env) }
      })
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      mod = require('../../e2e/auth-state')
    })
    jest.dontMock('../../e2e/login-credentials')
    return mod!
  }

  it('skips the suite when credentials are missing', () => {
    const { skipWithoutLogin, LOGIN_SKIP_REASON } = load({
      CLERK_SECRET_KEY: 'sk_test_x',
    })
    const fakeTest = { skip: jest.fn() }
    skipWithoutLogin(fakeTest)
    expect(fakeTest.skip).toHaveBeenCalledTimes(1)
    expect(fakeTest.skip).toHaveBeenCalledWith(true, LOGIN_SKIP_REASON)
  })

  it('keeps the suite enabled with full credentials', () => {
    const { skipWithoutLogin, LOGIN_SKIP_REASON } = load(full)
    const fakeTest = { skip: jest.fn() }
    skipWithoutLogin(fakeTest)
    expect(fakeTest.skip).toHaveBeenCalledTimes(1)
    expect(fakeTest.skip).toHaveBeenCalledWith(false, LOGIN_SKIP_REASON)
  })
})
