import { resolveAuthProvider } from '../authProvider'
import { isCnDisabledPath, resolveEdition } from '../edition'

describe('resolveEdition', () => {
  it('selects the global edition when EDITION is unset', () => {
    expect(resolveEdition(undefined)).toBe('global')
  })

  it.each(['global', 'cn'])('accepts the exact value %s', (value) => {
    expect(resolveEdition(value)).toBe(value)
  })

  it.each([
    ['an unknown value', 'bogus'],
    ['an empty string', ''],
    ['a different case', 'CN'],
    ['whitespace', ' cn'],
  ])('rejects %s with a diagnostic naming EDITION', (_name, value) => {
    expect(() => resolveEdition(value)).toThrow(/EDITION/)
  })
})

describe('AUTH_PROVIDER=none (ADR-113)', () => {
  it('is allowed with the cn edition', () => {
    expect(resolveAuthProvider('none', 'cn')).toBe('none')
  })

  it.each([
    ['an explicit global edition', 'global'],
    ['an unset edition', undefined],
  ])('is rejected with %s, naming AUTH_PROVIDER', (_name, edition) => {
    expect(() => resolveAuthProvider('none', edition)).toThrow(/AUTH_PROVIDER/)
  })

  it('leaves an unset AUTH_PROVIDER on Clerk in the cn edition', () => {
    expect(resolveAuthProvider(undefined, 'cn')).toBe('clerk')
  })
})

describe('isCnDisabledPath', () => {
  it.each([
    '/app',
    '/app/anything',
    '/account',
    '/admin/users/3',
    '/billing/history',
    '/invite',
    '/invite/abc',
    '/join/token',
    '/lookup',
    '/reader',
    '/reader/sample',
    '/reader/history',
    '/rephrase',
    '/saved',
    '/settings',
    '/stats',
    '/words',
    '/welcome',
    '/sign-in',
    '/sign-in/factor-one',
    '/sign-up',
    '/sign-up/verify',
    '/extension/connected',
    '/help',
    '/help/install/offline',
  ])('disables %s', (path) => {
    expect(isCnDisabledPath(path)).toBe(true)
  })

  it.each([
    '/',
    '/pricing',
    '/en',
    '/en/pricing',
    '/privacy',
    '/en/privacy',
    '/terms',
    '/refund',
    '/data-sources',
    '/robots.txt',
    '/sitemap.xml',
    '/application',
    '/helpful',
  ])('keeps %s', (path) => {
    expect(isCnDisabledPath(path)).toBe(false)
  })
})
