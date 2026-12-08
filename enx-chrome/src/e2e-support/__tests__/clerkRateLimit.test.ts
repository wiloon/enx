import { EventEmitter } from 'node:events'
import {
  ClerkRateLimit,
  frontendApiOrigin,
  parseRetryAfter,
  signInWithTicket,
  withObservedRateLimit,
  withRateLimitRetry,
  withUsersRateLimitRetry,
  type RetryingUsers,
} from '../../../e2e/clerk-rate-limit'

const limited = (retryAfter?: number) =>
  Object.assign(new Error('Too Many Requests'), { status: 429, retryAfter })

/** A fake operation that fails with each queued error, then succeeds. */
function fake(...failures: unknown[]) {
  const calls: number[] = []
  const operation = async () => {
    calls.push(calls.length)
    const failure = failures[calls.length - 1]
    if (failure) throw failure
    return 'ok'
  }
  return { operation, calls }
}

function fakeWait() {
  const waits: number[] = []
  return { wait: async (ms: number) => void waits.push(ms), waits }
}

describe('withRateLimitRetry', () => {
  it('waits the delay once and retries after a first 429', async () => {
    const { operation, calls } = fake(limited(4))
    const { wait, waits } = fakeWait()
    await expect(
      withRateLimitRetry(operation, '/v1/users', wait)
    ).resolves.toBe('ok')
    expect(waits).toEqual([4000])
    expect(calls).toHaveLength(2)
  })

  it('fails with the named error when both calls are rate-limited', async () => {
    const { operation, calls } = fake(limited(4), limited(4))
    const { wait, waits } = fakeWait()
    await expect(
      withRateLimitRetry(operation, '/v1/users', wait)
    ).rejects.toThrow('Clerk rate-limited (429): /v1/users, retry-after 4s')
    expect(calls).toHaveLength(2)
    expect(waits).toHaveLength(1)
  })

  it.each([
    ['over 30 seconds', 31, 'retry-after 31s'],
    ['unavailable', undefined, 'retry-after unavailable'],
    ['not a number', Number.NaN, 'retry-after unavailable'],
  ])('fails at once when the delay is %s', async (_, delay, suffix) => {
    const { operation, calls } = fake(limited(delay))
    const { wait, waits } = fakeWait()
    await expect(
      withRateLimitRetry(operation, '/v1/users', wait)
    ).rejects.toThrow(`Clerk rate-limited (429): /v1/users, ${suffix}`)
    expect(calls).toHaveLength(1)
    expect(waits).toHaveLength(0)
  })

  it('passes an ordinary error through with no wait and no retry', async () => {
    const boom = new Error('boom')
    const { operation, calls } = fake(boom)
    const { wait, waits } = fakeWait()
    await expect(withRateLimitRetry(operation, '/v1/users', wait)).rejects.toBe(
      boom
    )
    expect(calls).toHaveLength(1)
    expect(waits).toHaveLength(0)
  })
})

describe('withUsersRateLimitRetry', () => {
  it('retries a rate-limited deleteUser under the user path', async () => {
    let calls = 0
    const users = {
      createUser: jest.fn(),
      getUserList: jest.fn(),
      deleteUser: jest.fn(async () => {
        if (++calls === 1) throw limited(1)
        return {}
      }),
    } as unknown as RetryingUsers
    const { wait, waits } = fakeWait()
    await withUsersRateLimitRetry(users, wait).deleteUser('user_1')
    expect(calls).toBe(2)
    expect(waits).toEqual([1000])
  })

  it('retries a rate-limited createUser with its arguments', async () => {
    let calls = 0
    const createUser = jest.fn(async (_params: unknown) => {
      if (++calls === 1) throw limited(2)
      return { id: 'user_1' }
    })
    const users = { createUser } as unknown as RetryingUsers
    const { wait, waits } = fakeWait()
    const params = { emailAddress: ['a@example.com'] }
    await expect(
      withUsersRateLimitRetry(users, wait).createUser(params)
    ).resolves.toEqual({ id: 'user_1' })
    expect(waits).toEqual([2000])
    expect(createUser.mock.calls).toEqual([[params], [params]])
  })

  it('retries a rate-limited getUserList with its arguments', async () => {
    let calls = 0
    const getUserList = jest.fn(async (_params: unknown) => {
      if (++calls === 1) throw limited(3)
      return { data: [], totalCount: 0 }
    })
    const users = { getUserList } as unknown as RetryingUsers
    const { wait, waits } = fakeWait()
    const params = { userId: ['user_1'] }
    await expect(
      withUsersRateLimitRetry(users, wait).getUserList(params)
    ).resolves.toEqual({ data: [], totalCount: 0 })
    expect(waits).toEqual([3000])
    expect(getUserList.mock.calls).toEqual([[params], [params]])
  })

  it('names the user path when deleteUser is rate-limited twice', async () => {
    const users = {
      deleteUser: async () => {
        throw limited(1)
      },
    } as unknown as RetryingUsers
    await expect(
      withUsersRateLimitRetry(users, fakeWait().wait).deleteUser('user_1')
    ).rejects.toThrow(
      'Clerk rate-limited (429): /v1/users/user_1, retry-after 1s'
    )
  })
})

describe('signInWithTicket', () => {
  const ORIGIN = 'https://fancy-cat-1.clerk.accounts.dev'

  it('passes a ticket failure with no browser 429 through unchanged', async () => {
    const original = Object.assign(new Error('Clerk API down'), { status: 500 })
    const signIn = jest.fn(async (_ticket: string) => undefined)
    await expect(
      signInWithTicket(
        new EventEmitter() as never,
        ORIGIN,
        async () => {
          throw original
        },
        signIn,
        fakeWait().wait
      )
    ).rejects.toBe(original)
    expect(signIn).not.toHaveBeenCalled()
  })

  it('retries a rate-limited ticket request and signs in with its ticket', async () => {
    let calls = 0
    const signIn = jest.fn(async (_ticket: string) => undefined)
    const { wait, waits } = fakeWait()
    await signInWithTicket(
      new EventEmitter() as never,
      ORIGIN,
      async () => {
        if (++calls === 1) throw limited(5)
        return 'tkn'
      },
      signIn,
      wait
    )
    expect(waits).toEqual([5000])
    expect(signIn.mock.calls).toEqual([['tkn']])
  })
})

describe('parseRetryAfter', () => {
  it.each([
    ['7', 7],
    [undefined, undefined],
    ['soon', undefined],
    ['-3', undefined],
  ])('reads %p as %p', (header, expected) => {
    expect(parseRetryAfter(header)).toBe(expected)
  })
})

describe('frontendApiOrigin', () => {
  it('decodes the host from a publishable key', () => {
    const key = `pk_test_${Buffer.from('fancy-cat-1.clerk.accounts.dev$').toString('base64')}`
    expect(frontendApiOrigin(key)).toBe(
      'https://fancy-cat-1.clerk.accounts.dev'
    )
  })
})

describe('withObservedRateLimit', () => {
  const ORIGIN = 'https://fancy-cat-1.clerk.accounts.dev'
  const response = (url: string, status: number, retryAfter?: string) => ({
    status: () => status,
    url: () => url,
    headers: () => (retryAfter ? { 'retry-after': retryAfter } : {}),
  })

  it('reports a surfaced Frontend API 429 in place of the sign-in failure', async () => {
    const page = new EventEmitter()
    const error = await withObservedRateLimit(
      page as never,
      ORIGIN,
      async () => {
        page.emit(
          'response',
          response(`${ORIGIN}/v1/client/sign_ins?x=1`, 429, '6')
        )
        throw new Error('Failed to sign in')
      }
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ClerkRateLimit)
    expect((error as Error).message).toBe(
      'Clerk rate-limited (429): /v1/client/sign_ins, retry-after 6s'
    )
    expect(page.listenerCount('response')).toBe(0)
  })

  it('surfaces the original failure when no 429 was observed', async () => {
    const page = new EventEmitter()
    const original = new Error('Failed to sign in')
    await expect(
      withObservedRateLimit(page as never, ORIGIN, async () => {
        page.emit('response', response('https://other.example/x', 429, '6'))
        page.emit('response', response(`${ORIGIN}/v1/client`, 200))
        throw original
      })
    ).rejects.toBe(original)
    expect(page.listenerCount('response')).toBe(0)
  })
})
