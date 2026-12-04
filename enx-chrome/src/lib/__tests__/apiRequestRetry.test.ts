import {
  classifyStatus,
  decideApiRequestRetry,
  type ApiRequestEvent,
} from '../apiRequestRetry'

const both = { retry: true, gatewayRetry: true }
const gatewayOnly = { retry: false, gatewayRetry: true }
const none = { retry: false, gatewayRetry: false }

describe('classifyStatus', () => {
  it.each([
    [499, 'none'],
    [500, '5xx'],
    [503, '5xx'],
    [200, 'none'],
  ])('%i is %s', (status, want) => {
    expect(classifyStatus(status)).toBe(want)
  })
})

describe('decideApiRequestRetry', () => {
  it.each<ApiRequestEvent>(['network failure', '5xx'])(
    'an opted-in call waits 500 then 1500 ms on %s, then stops',
    event => {
      expect(decideApiRequestRetry(both, 0, event)).toEqual({ waitMs: 500 })
      expect(decideApiRequestRetry(both, 1, event)).toEqual({ waitMs: 1500 })
      expect(decideApiRequestRetry(both, 2, event)).toBe('stop')
    }
  )

  it('shares one budget across network failures and server errors', () => {
    expect(decideApiRequestRetry(both, 1, 'network failure')).toEqual({
      waitMs: 1500,
    })
    expect(decideApiRequestRetry(both, 2, '5xx')).toBe('stop')
  })

  it('an opted-in call never replays on a gateway event, even with a fresh count', () => {
    expect(decideApiRequestRetry(both, 0, 'gateway 503')).toBe('stop')
    expect(decideApiRequestRetry(both, 2, 'gateway 503')).toBe('stop')
  })

  it('a default call replays a gateway 503 after 500 then 1500 ms', () => {
    expect(decideApiRequestRetry(gatewayOnly, 0, 'gateway 503')).toEqual({
      waitMs: 500,
    })
    expect(decideApiRequestRetry(gatewayOnly, 1, 'gateway 503')).toEqual({
      waitMs: 1500,
    })
    expect(decideApiRequestRetry(gatewayOnly, 2, 'gateway 503')).toBe('stop')
  })

  it('a default call stops on network failures and server errors', () => {
    expect(decideApiRequestRetry(gatewayOnly, 0, 'network failure')).toBe(
      'stop'
    )
    expect(decideApiRequestRetry(gatewayOnly, 0, '5xx')).toBe('stop')
  })

  it('the gateway opt-out stops at once', () => {
    expect(decideApiRequestRetry(none, 0, 'gateway 503')).toBe('stop')
  })

  it('no event never replays', () => {
    expect(decideApiRequestRetry(both, 0, 'none')).toBe('stop')
    expect(decideApiRequestRetry(gatewayOnly, 0, 'none')).toBe('stop')
  })
})
