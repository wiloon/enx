import type { AuthClient } from '../auth'
import { createSessionTokenSource, SessionChanged } from '../sessionTokenSource'

type Mint = (opts?: { forceRefresh?: boolean }) => Promise<string | null>

const fakeClerk = (hasSession: boolean, getToken: Mint): AuthClient =>
  ({ hasSession: () => hasSession, getToken }) as unknown as AuthClient

const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const setup = (
  initial: () => Promise<AuthClient>,
  delays: number[] = [10, 20]
) => {
  const getSyncedClerk = jest.fn(initial)
  const resetClerkSession = jest.fn()
  const sleep = jest.fn(async () => {})
  const swlog = jest.fn()
  const captured = jest.fn(() => () => true)
  const source = createSessionTokenSource({
    getSyncedClerk,
    resetClerkSession,
    capture: captured,
    sleep,
    swlog,
    getTokenRetryDelaysMs: delays,
  })
  return { source, getSyncedClerk, resetClerkSession, sleep, captured }
}

describe('sessionTokenSource', () => {
  it('returns the first mint with no wait or recheck', async () => {
    const mint = jest.fn<ReturnType<Mint>, Parameters<Mint>>(async () => 'tok')
    const t = setup(async () => fakeClerk(true, mint))
    const r = await t.source.getSessionToken()
    expect(r).toMatchObject({
      token: 'tok',
      sync: 'present',
      failedMints: 0,
      lastMintError: null,
      recheck: null,
    })
    expect(t.sleep).not.toHaveBeenCalled()
    expect(t.resetClerkSession).not.toHaveBeenCalled()
    expect(mint).toHaveBeenCalledWith(undefined)
  })

  it('waits after a failed mint and reports it', async () => {
    const mint = jest
      .fn<ReturnType<Mint>, Parameters<Mint>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('tok')
    const t = setup(async () => fakeClerk(true, mint))
    const r = await t.source.getSessionToken()
    expect(r.token).toBe('tok')
    expect(r.failedMints).toBe(1)
    expect(r.lastMintError).toBe('Error: boom')
    expect(t.sleep.mock.calls).toEqual([[10]])
  })

  it('passes forceRefresh to every initial mint', async () => {
    const mint = jest
      .fn<ReturnType<Mint>, Parameters<Mint>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('tok')
    const t = setup(async () => fakeClerk(true, mint))
    const r = await t.source.getSessionToken({ forceRefresh: true })
    expect(r.lastMintError).toBe('returned null')
    expect(mint.mock.calls).toEqual([
      [{ forceRefresh: true }],
      [{ forceRefresh: true }],
    ])
  })

  it('uses a supplied synced client without syncing', async () => {
    const mint = jest.fn<ReturnType<Mint>, Parameters<Mint>>(async () => 'tok')
    const t = setup(async () => {
      throw new Error('unused')
    })
    const r = await t.source.getSessionToken({
      synced: fakeClerk(true, mint),
    })
    expect(r.token).toBe('tok')
    expect(t.getSyncedClerk).not.toHaveBeenCalled()
  })

  it('returns absent with no mints when the session is gone', async () => {
    const mint = jest.fn<ReturnType<Mint>, Parameters<Mint>>()
    const t = setup(async () => fakeClerk(false, mint))
    const r = await t.source.getSessionToken()
    expect(r).toMatchObject({
      token: null,
      sync: 'absent',
      failedMints: 0,
      lastMintError: null,
      recheck: null,
    })
    expect(mint).not.toHaveBeenCalled()
    expect(t.resetClerkSession).not.toHaveBeenCalled()
  })

  it('returns unconfirmed on an ordinary initial sync error, capturing after it', async () => {
    const order: string[] = []
    const t = setup(async () => {
      order.push('sync')
      throw new Error('net')
    })
    t.captured.mockImplementation(() => {
      order.push('capture')
      return () => true
    })
    const r = await t.source.getSessionToken()
    expect(r).toMatchObject({
      token: null,
      sync: 'unconfirmed',
      failedMints: 0,
      lastMintError: null,
      recheck: null,
    })
    expect(order).toEqual(['sync', 'capture'])
    expect(t.resetClerkSession).not.toHaveBeenCalled()
  })

  it('captures isCurrent after the initial sync settles', async () => {
    const order: string[] = []
    const mint = jest.fn<ReturnType<Mint>, Parameters<Mint>>(async () => {
      order.push('mint')
      return 'tok'
    })
    const t = setup(async () => {
      order.push('sync')
      return fakeClerk(true, mint)
    })
    t.captured.mockImplementation(() => {
      order.push('capture')
      return () => true
    })
    await t.source.getSessionToken()
    expect(order).toEqual(['sync', 'capture', 'mint'])
  })

  it('rejects with the same SessionChanged from the initial sync', async () => {
    const err = new SessionChanged()
    const t = setup(async () => {
      throw err
    })
    await expect(t.source.getSessionToken()).rejects.toBe(err)
  })

  describe('after every initial mint fails', () => {
    const failing = (): Mint => jest.fn(async () => null)

    it('waits in order and reports an absent recheck without a fresh mint', async () => {
      const mint = failing()
      const t = setup(async () => fakeClerk(true, mint))
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockResolvedValueOnce(fakeClerk(false, mint))
      const r = await t.source.getSessionToken()
      expect(t.sleep.mock.calls).toEqual([[10], [20]])
      expect(r).toMatchObject({
        token: null,
        sync: 'present',
        failedMints: 3,
        lastMintError: 'returned null',
        recheck: 'absent',
      })
      expect(mint).toHaveBeenCalledTimes(3)
      expect(t.resetClerkSession).toHaveBeenCalledTimes(1)
    })

    it('makes one forced mint on a present recheck', async () => {
      const mint = failing()
      const fresh = jest.fn<ReturnType<Mint>, Parameters<Mint>>(
        async () => 'fresh'
      )
      const t = setup(async () => fakeClerk(true, mint))
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockResolvedValueOnce(fakeClerk(true, fresh))
      const r = await t.source.getSessionToken()
      expect(r).toMatchObject({
        token: 'fresh',
        sync: 'present',
        recheck: 'present',
      })
      expect(fresh.mock.calls).toEqual([[{ forceRefresh: true }]])
    })

    it('returns a null token when the fresh mint throws', async () => {
      const mint = failing()
      const fresh = jest.fn<ReturnType<Mint>, Parameters<Mint>>(async () => {
        throw new Error('x')
      })
      const t = setup(async () => fakeClerk(true, mint))
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockResolvedValueOnce(fakeClerk(true, fresh))
      const r = await t.source.getSessionToken()
      expect(r).toMatchObject({ token: null, recheck: 'present' })
    })

    it('returns unconfirmed on an ordinary recheck sync error', async () => {
      const mint = failing()
      const t = setup(async () => fakeClerk(true, mint))
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockRejectedValueOnce(new Error('net'))
      const r = await t.source.getSessionToken()
      expect(r).toMatchObject({
        token: null,
        sync: 'present',
        recheck: 'unconfirmed',
      })
    })

    it('shares one recheck among parallel callers, then starts a new one', async () => {
      const mint = failing()
      const gate = deferred<AuthClient>()
      const fresh = jest.fn<ReturnType<Mint>, Parameters<Mint>>(
        async () => 'fresh'
      )
      const t = setup(async () => fakeClerk(true, mint))
      let calls = 0
      t.getSyncedClerk.mockImplementation(async () => {
        calls++
        // Initial syncs resolve at once; the recheck sync is held open.
        if (calls <= 3) return fakeClerk(true, mint)
        return gate.promise
      })
      const all = Promise.all([
        t.source.getSessionToken(),
        t.source.getSessionToken(),
        t.source.getSessionToken(),
      ])
      // Let every caller exhaust its mints and reach the held recheck.
      for (let i = 0; i < 20; i++) await Promise.resolve()
      expect(t.resetClerkSession).toHaveBeenCalledTimes(1)
      expect(t.getSyncedClerk).toHaveBeenCalledTimes(4)
      gate.resolve(fakeClerk(true, fresh))
      const results = await all
      expect(results.map(r => r.token)).toEqual(['fresh', 'fresh', 'fresh'])
      expect(fresh).toHaveBeenCalledTimes(1)

      t.getSyncedClerk.mockReset()
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockResolvedValueOnce(fakeClerk(true, fresh))
      await t.source.getSessionToken()
      expect(t.resetClerkSession).toHaveBeenCalledTimes(2)
      expect(fresh).toHaveBeenCalledTimes(2)
    })

    it('rejects every waiter with the same SessionChanged, then recovers', async () => {
      const mint = failing()
      const gate = deferred<AuthClient>()
      const t = setup(async () => fakeClerk(true, mint))
      let calls = 0
      t.getSyncedClerk.mockImplementation(async () => {
        calls++
        if (calls <= 2) return fakeClerk(true, mint)
        return gate.promise
      })
      const settled = Promise.allSettled([
        t.source.getSessionToken(),
        t.source.getSessionToken(),
      ])
      for (let i = 0; i < 20; i++) await Promise.resolve()
      const err = new SessionChanged()
      gate.reject(err)
      const results = await settled
      for (const r of results) {
        expect(r.status).toBe('rejected')
        expect((r as PromiseRejectedResult).reason).toBe(err)
      }
      expect(t.resetClerkSession).toHaveBeenCalledTimes(1)

      t.getSyncedClerk.mockReset()
      t.getSyncedClerk
        .mockResolvedValueOnce(fakeClerk(true, mint))
        .mockResolvedValueOnce(fakeClerk(false, mint))
      const r = await t.source.getSessionToken()
      expect(r.recheck).toBe('absent')
      expect(t.resetClerkSession).toHaveBeenCalledTimes(2)
    })
  })
})
