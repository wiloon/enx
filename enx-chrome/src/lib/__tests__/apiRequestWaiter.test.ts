import { createRetryWaiter } from '../apiRequestWaiter'

const setup = (policy: { retry: boolean; gatewayRetry: boolean }) => {
  const sleep = jest.fn(async (_ms: number) => {})
  const log = jest.fn()
  const waitToRetry = createRetryWaiter({
    policy,
    endpoint: '/api/x',
    sleep,
    log,
  })
  return { sleep, log, waitToRetry }
}

describe('createRetryWaiter', () => {
  it('waits, logs and reports true while the idempotent budget lasts', async () => {
    const { sleep, log, waitToRetry } = setup({
      retry: true,
      gatewayRetry: true,
    })
    expect(await waitToRetry('5xx', 'HTTP 500')).toBe(true)
    expect(sleep).toHaveBeenLastCalledWith(500)
    expect(log).toHaveBeenLastCalledWith(
      'HTTP 500 from /api/x, retry 1 in 500ms',
      'warn'
    )
    expect(await waitToRetry('network failure', 'network failure')).toBe(true)
    expect(sleep).toHaveBeenLastCalledWith(1500)
    expect(await waitToRetry('5xx', 'HTTP 500')).toBe(false)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('neither waits nor logs when the policy stops', async () => {
    const { sleep, log, waitToRetry } = setup({
      retry: false,
      gatewayRetry: true,
    })
    expect(await waitToRetry('5xx', 'HTTP 500')).toBe(false)
    expect(sleep).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps one count per waiter', async () => {
    const a = setup({ retry: false, gatewayRetry: true })
    const b = setup({ retry: false, gatewayRetry: true })
    await a.waitToRetry('gateway 503', 'gateway 503')
    await a.waitToRetry('gateway 503', 'gateway 503')
    expect(await a.waitToRetry('gateway 503', 'gateway 503')).toBe(false)
    expect(await b.waitToRetry('gateway 503', 'gateway 503')).toBe(true)
  })
})
