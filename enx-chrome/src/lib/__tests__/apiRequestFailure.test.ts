import {
  mapApiRequestFailure,
  SERVICE_UNAVAILABLE_MESSAGE,
} from '../apiRequestFailure'
import { LOOKUP_QUOTA_MESSAGE } from '../rateLimit'

const map = (
  status: number,
  body: unknown,
  retryAfter: string | null = null,
  statusText = 'Nope'
) => mapApiRequestFailure({ status, statusText, body, retryAfter })

describe('mapApiRequestFailure', () => {
  it('prefers error, then message, then the status line', () => {
    expect(map(400, { error: 'e', message: 'm' }).result.error).toBe('e')
    expect(map(400, { error: '', message: 'm' }).result.error).toBe('m')
    expect(map(400, {}).result.error).toBe('HTTP 400: Nope')
  })

  it('passes through code, upgrade and Retry-After seconds', () => {
    expect(
      map(
        429,
        { message: 'x', code: 'lookup_quota_exceeded', upgrade: true },
        '2'
      )
    ).toEqual({
      result: {
        success: false,
        error: 'x',
        status: 429,
        code: 'lookup_quota_exceeded',
        upgrade: true,
        retryAfterMs: 2000,
      },
      event: 'none',
    })
  })

  it('drops an empty code, a non-literal upgrade and a bad Retry-After', () => {
    for (const header of [null, '0', '-1', 'soon', 'Infinity']) {
      expect(map(400, { code: '', upgrade: 'yes' }, header).result).toEqual({
        success: false,
        error: 'HTTP 400: Nope',
        status: 400,
      })
    }
  })

  it.each([
    ['a failed parse', undefined],
    ['null', null],
    ['a string', 'oops'],
    ['a number', 7],
  ])('treats %s as a missing body', (_name, body) => {
    expect(map(502, body)).toEqual({
      result: {
        success: false,
        error: SERVICE_UNAVAILABLE_MESSAGE,
        status: 502,
      },
      event: 'none',
    })
    expect(map(400, body).result.error).toBe('HTTP 400: Nope')
  })

  it('words a bare quota 429, coded or legacy, but not a rate-limit 429', () => {
    expect(map(429, {}).result.error).toBe(LOOKUP_QUOTA_MESSAGE)
    expect(map(429, { code: 'lookup_quota_exceeded' }).result.error).toBe(
      LOOKUP_QUOTA_MESSAGE
    )
    expect(map(429, { code: 'too_many_requests' }).result.error).toBe(
      'HTTP 429: Nope'
    )
    expect(map(429, { message: 'mine' }).result.error).toBe('mine')
  })

  it('answers a gateway 503 with the service message and the gateway event', () => {
    expect(map(503, { message: 'no peer' })).toMatchObject({
      result: { error: SERVICE_UNAVAILABLE_MESSAGE },
      event: 'gateway 503',
    })
  })

  it.each([502, 504])('a gateway %i has no gateway 503 event', status => {
    expect(map(status, { message: 'upstream' })).toMatchObject({
      result: { error: SERVICE_UNAVAILABLE_MESSAGE },
      event: 'none',
    })
  })

  it('treats the presence of success or error as an enx-api response', () => {
    expect(map(503, { success: false, message: 'Dictionary down' })).toEqual({
      result: { success: false, error: 'Dictionary down', status: 503 },
      event: 'none',
    })
    expect(map(503, { error: '' }).event).toBe('none')
  })
})
