import { resolveAuthProvider, resolveLogtoConfig } from '../authProvider'

describe('resolveAuthProvider (ADR-036 Decision 3)', () => {
  it('selects Clerk when AUTH_PROVIDER is unset', () => {
    expect(resolveAuthProvider(undefined)).toBe('clerk')
  })

  it('selects Clerk for the exact value "clerk"', () => {
    expect(resolveAuthProvider('clerk')).toBe('clerk')
  })

  it('selects Logto for the exact value logto', () => {
    expect(resolveAuthProvider('logto', 'cn')).toBe('logto')
  })

  it.each([
    ['an unknown value', 'okta'],
    ['an empty string', ''],
    ['whitespace', '  '],
    ['a different case', 'Clerk'],
  ])('rejects %s with a diagnostic naming AUTH_PROVIDER', (_name, value) => {
    expect(() => resolveAuthProvider(value)).toThrow(/AUTH_PROVIDER/)
    expect(() => resolveAuthProvider(value)).toThrow(/"clerk"/)
  })
})

const logtoEnv = {
  LOGTO_ENDPOINT: 'https://auth.example.test',
  LOGTO_APP_ID: 'app-id',
  LOGTO_APP_SECRET: 'test-secret',
  LOGTO_COOKIE_SECRET: 'a'.repeat(32),
  LOGTO_API_RESOURCE: 'https://api.example.test',
  LOGTO_BASE_URL: 'https://enx.example.test',
}

it('resolves isolated server-side Logto configuration', () => {
  expect(resolveLogtoConfig(logtoEnv)).toEqual({
    endpoint: logtoEnv.LOGTO_ENDPOINT,
    appId: logtoEnv.LOGTO_APP_ID,
    appSecret: logtoEnv.LOGTO_APP_SECRET,
    cookieSecret: logtoEnv.LOGTO_COOKIE_SECRET,
    resources: [logtoEnv.LOGTO_API_RESOURCE],
    scopes: ['profile', 'email'],
    baseUrl: logtoEnv.LOGTO_BASE_URL,
    cookieSecure: true,
  })
})

it.each(Object.keys(logtoEnv))('rejects a missing %s', (key) => {
  expect(() => resolveLogtoConfig({ ...logtoEnv, [key]: '' })).toThrow(key)
})

it('rejects malformed URLs and short cookie secrets', () => {
  expect(() =>
    resolveLogtoConfig({ ...logtoEnv, LOGTO_ENDPOINT: 'javascript:alert(1)' })
  ).toThrow('LOGTO_ENDPOINT')
  expect(() =>
    resolveLogtoConfig({ ...logtoEnv, LOGTO_COOKIE_SECRET: 'short' })
  ).toThrow('LOGTO_COOKIE_SECRET')
})
