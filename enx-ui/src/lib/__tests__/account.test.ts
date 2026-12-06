import { deleteConfirmed, isAccountDisabled, isEmailRequired } from '../account'

// Fixtures are built from code points: the file stays ASCII-only.
const fixture = (s: string, idx: number, code: number) => {
  const cps = Array.from(s)
  if (cps.length !== 7 || cps[idx].codePointAt(0) !== code) {
    throw new Error(`bad fixture: ${JSON.stringify(s)}`)
  }
  return s
}

describe('deleteConfirmed (the deletion confirmation)', () => {
  it.each([
    ['A1', 'DELETE'],
    ['A2', ' DELETE '],
    ['A3', '\tDELETE\t'],
    ['A4', '\r\nDELETE\r\n'],
  ])('accepts %s', (_name, typed) => {
    expect(deleteConfirmed(typed)).toBe(true)
  })

  it.each([
    ['R1', 'delete'],
    ['R2', ''],
    ['R3', 'me@example.com'],
    ['R4', fixture('\u00A0DELETE', 0, 0xa0)],
    ['R5', fixture('\uFEFFDELETE', 0, 0xfeff)],
    ['R6', fixture('DELETE\u0085', 6, 0x85)],
  ])('refuses %s', (_name, typed) => {
    expect(deleteConfirmed(typed)).toBe(false)
  })
})

describe('isAccountDisabled', () => {
  it('reads the account_disabled error code', () => {
    expect(isAccountDisabled(403, { code: 'account_disabled' })).toBe(true)
  })

  it('ignores other 403s and other statuses', () => {
    expect(isAccountDisabled(403, { message: 'admin access required' })).toBe(
      false
    )
    expect(isAccountDisabled(400, { code: 'account_disabled' })).toBe(false)
    expect(isAccountDisabled(403, null)).toBe(false)
  })
})

describe('isEmailRequired (ADR-015)', () => {
  it('reads the email_required error code of a 403', () => {
    expect(isEmailRequired(403, { code: 'email_required' })).toBe(true)
  })

  it('ignores other 403s and other statuses', () => {
    expect(isEmailRequired(403, { code: 'account_disabled' })).toBe(false)
    expect(isEmailRequired(403, { message: 'admin access required' })).toBe(
      false
    )
    expect(isEmailRequired(401, { code: 'email_required' })).toBe(false)
    expect(isEmailRequired(403, null)).toBe(false)
  })
})
