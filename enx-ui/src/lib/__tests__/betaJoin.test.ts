import {
  betaJoinReturnPath,
  noticeOfFailure,
  noticeOfPreview,
} from '../betaJoin'

describe('noticeOfPreview', () => {
  it('lets a claimable invite through', () => {
    expect(noticeOfPreview('claimable')).toBe('claimable')
  })

  it.each([
    'not_found',
    'revoked',
    'expired',
    'full',
    'program_ended',
    'wrong_email',
    'already_member',
    'already_claimed',
    'unavailable',
  ])('names the refusal %s', (state) => {
    expect(noticeOfPreview(state)).toBe(state)
  })

  it.each([undefined, null, 42, 'something_new', ''])(
    'treats an unrecognised state %p as a failure to retry',
    (state) => {
      expect(noticeOfPreview(state)).toBe('retry')
    }
  )

  it('maps a removed membership to one notice on the signed-in preview', () => {
    expect(noticeOfPreview('already_claimed', 'removed')).toBe(
      'membership_ended'
    )
  })

  it.each([undefined, null, '', 'program_ended', 'REMOVED', ' removed'])(
    'keeps already_claimed when the preview end reason is %p',
    (reason) => {
      expect(noticeOfPreview('already_claimed', reason)).toBe('already_claimed')
    }
  )

  it.each(['program_ended', 'already_member', 'claimable'])(
    'ignores a removed end reason on preview state %s',
    (state) => {
      expect(noticeOfPreview(state, 'removed')).toBe(state)
    }
  )
})

describe('noticeOfFailure', () => {
  const none = { accountDisabled: false }

  it.each([
    [404, 'not_found'],
    [409, 'revoked'],
    [409, 'expired'],
    [409, 'full'],
    [409, 'program_ended'],
    [409, 'wrong_email'],
    [409, 'already_member'],
    [409, 'already_claimed'],
    [503, 'unavailable'],
  ])('maps the POST refusal %i %s to its own notice', (status, code) => {
    expect(noticeOfFailure({ status, code }, none)).toBe(code)
  })

  it('reports a disabled account on the first answer', () => {
    expect(
      noticeOfFailure({ status: 403, code: 'account_disabled' }, none)
    ).toBe('account_disabled')
  })

  it('reports a disabled account when the client was already latched', () => {
    expect(
      noticeOfFailure(
        { error: 'This account has been disabled.' },
        { accountDisabled: true }
      )
    ).toBe('account_disabled')
  })

  it('reports a missing email address', () => {
    expect(noticeOfFailure({ status: 403, code: 'email_required' }, none)).toBe(
      'email_required'
    )
  })

  it.each(['user_not_found', undefined])(
    'asks for a fresh sign-in on a 401 (code %p)',
    (code) => {
      expect(noticeOfFailure({ status: 401, code }, none)).toBe('sign_in_again')
    }
  )

  it('asks to try again later while the account is being deleted', () => {
    expect(
      noticeOfFailure({ status: 503, code: 'deletion_in_progress' }, none)
    ).toBe('deletion_in_progress')
  })

  it.each([
    [{ status: 500 }],
    [{ status: 502, code: 'whatever' }],
    [{ status: 503 }],
    [{ error: "Can't reach Catglish right now." }],
    [{ status: 418, code: 'unheard_of' }],
    [{}],
  ])('falls back to a retry for %p', (resp) => {
    expect(noticeOfFailure(resp, none)).toBe('retry')
  })

  it('maps a removed membership to the same notice on a claim refusal', () => {
    expect(
      noticeOfFailure(
        {
          status: 409,
          code: 'already_claimed',
          membershipEndReason: 'removed',
        },
        none
      )
    ).toBe('membership_ended')
  })

  it.each([undefined, null, '', 'program_ended', 'REMOVED'])(
    'keeps already_claimed when the claim end reason is %p',
    (reason) => {
      expect(
        noticeOfFailure(
          { status: 409, code: 'already_claimed', membershipEndReason: reason },
          none
        )
      ).toBe('already_claimed')
    }
  )

  it.each(['program_ended', 'already_member'])(
    'ignores a removed end reason on claim code %s',
    (code) => {
      expect(
        noticeOfFailure(
          { status: 409, code, membershipEndReason: 'removed' },
          none
        )
      ).toBe(code)
    }
  )
})

describe('betaJoinReturnPath', () => {
  it('returns to the exact invite, encoding the token', () => {
    expect(betaJoinReturnPath('abc')).toBe('/join/abc')
    expect(betaJoinReturnPath('a/b c')).toBe('/join/a%2Fb%20c')
  })
})
