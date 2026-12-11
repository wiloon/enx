import { act, render } from '@testing-library/react'
import SentryUser from '../SentryUser'
import { captureIfEnabled, initSentry } from '@/lib/sentry/init'

// A fake SDK whose captured events carry the user set at capture time.
const mockSdk = (() => {
  let current: unknown = null
  return {
    init: jest.fn(),
    setUser: jest.fn((user: unknown) => {
      current = user
    }),
    captureException: jest.fn(),
    events: [] as unknown[],
    capture(this: { events: unknown[] }) {
      this.events.push(current)
    },
    reset() {
      current = null
      this.events.length = 0
    },
  }
})()
jest.mock('@sentry/nextjs', () => ({
  init: (...a: unknown[]) => mockSdk.init(...a),
  setUser: (u: unknown) => mockSdk.setUser(u),
  captureException: () => mockSdk.capture(),
}))

let mockMe: { me: { id: string } | undefined; isLoading: boolean } = {
  me: undefined,
  isLoading: false,
}
jest.mock('@/hooks/useMe', () => ({ useMe: () => mockMe }))

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeAll(async () => {
  initSentry({
    SENTRY_DSN: 'https://key@o1.ingest.sentry.io/2',
    ENX_VERSION: '',
    EDITION: 'global',
  })
  await flush()
})

beforeEach(() => {
  mockSdk.setUser.mockClear()
  mockSdk.reset()
  mockMe = { me: undefined, isLoading: false }
})

async function capturedUser() {
  await captureIfEnabled(new Error('boom'))
  return mockSdk.events[mockSdk.events.length - 1]
}

async function renderWith(me: { id: string } | undefined, isLoading = false) {
  mockMe = { me, isLoading }
  const view = render(<SentryUser />)
  await act(async () => {
    await flush()
  })
  return {
    view,
    update: async (
      next: { id: string } | undefined,
      loading = false
    ) => {
      mockMe = { me: next, isLoading: loading }
      view.rerender(<SentryUser />)
      await act(async () => {
        await flush()
      })
    },
  }
}

it('sets only the enx user ID once the account is known', async () => {
  const { update } = await renderWith(undefined)
  expect(await capturedUser()).toBeNull()

  await update({ id: 'user-a', ...{ email: 'a@x.io', name: 'A' } })

  expect(mockSdk.setUser).toHaveBeenLastCalledWith({ id: 'user-a' })
  expect(await capturedUser()).toEqual({ id: 'user-a' })
})

it('clears the user on sign-out and while the next account is pending', async () => {
  const { update } = await renderWith({ id: 'user-a' })
  expect(await capturedUser()).toEqual({ id: 'user-a' })

  await update(undefined)
  expect(mockSdk.setUser).toHaveBeenLastCalledWith(null)
  expect(await capturedUser()).toBeNull()

  await update({ id: 'user-b' })
  expect(await capturedUser()).toEqual({ id: 'user-b' })

  await update(undefined, true)
  expect(await capturedUser()).toBeNull()
})

it('keeps the last user for a report made after the providers are gone', async () => {
  const { view } = await renderWith({ id: 'user-a' })

  view.unmount()

  expect(mockSdk.setUser).toHaveBeenLastCalledWith({ id: 'user-a' })
  expect(await capturedUser()).toEqual({ id: 'user-a' })
})
