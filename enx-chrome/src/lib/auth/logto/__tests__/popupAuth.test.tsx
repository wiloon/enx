import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider } from 'jotai'
import Login from '@/components/Login'
import SignOutButton from '@/components/SignOutButton'
import { deferred } from '@/test/deferred'
import type { AuthSessionView } from '@/lib/auth/types'
import { LogtoPopupAuthProvider } from '../popupAuth'

const absent = {
  isLoaded: true,
  isSignedIn: false,
  user: null,
  sessionId: null,
}
const present = {
  ...absent,
  isSignedIn: true,
  user: { id: 'subject', fullName: null, username: null, primaryEmail: null },
}
const send = jest.mocked(chrome.runtime.sendMessage)

function mount() {
  return render(
    <Provider>
      <LogtoPopupAuthProvider>
        <Login>
          <SignOutButton />
        </Login>
      </LogtoPopupAuthProvider>
    </Provider>
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  send.mockReset()
})

const listener = () =>
  jest.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0]
const notify = (session: AuthSessionView) =>
  act(async () => {
    listener()({ action: 'authSessionUpdated', session }, {}, () => {})
  })

it('subscribes before querying and preserves a newer worker notification on reopening', async () => {
  const held = deferred<AuthSessionView>()
  send.mockReturnValueOnce(held.promise)
  const { unmount } = mount()
  const add = jest.mocked(chrome.runtime.onMessage.addListener)
  expect(add.mock.invocationCallOrder[0]).toBeLessThan(
    send.mock.invocationCallOrder[0]
  )
  await notify(present)
  await act(async () => held.resolve(absent))
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  unmount()
  expect(chrome.runtime.onMessage.removeListener).toHaveBeenCalledWith(
    listener()
  )
})

it('requeries after an initial observation failure', async () => {
  send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(absent)
  mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  expect(
    await screen.findByRole('button', { name: 'Sign in' })
  ).toBeInTheDocument()
  expect(send.mock.calls).toEqual([
    [{ action: 'getAuthSession' }],
    [{ action: 'getAuthSession' }],
  ])
})

it.each(['success', 'cancelled', 'error'] as const)(
  'settles sign-in %s and coalesces pending clicks',
  async outcome => {
    const held = deferred<object>()
    send.mockResolvedValueOnce(absent).mockReturnValueOnce(held.promise)
    mount()
    const button = await screen.findByRole('button', { name: 'Sign in' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(send.mock.calls).toEqual([
      [{ action: 'getAuthSession' }],
      [{ action: 'openWebSignIn' }],
    ])
    await act(async () =>
      held.resolve(
        outcome === 'success'
          ? { success: true, session: present }
          : { success: false, outcome, session: absent }
      )
    )
    if (outcome === 'success') {
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
    } else if (outcome === 'cancelled') {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    } else {
      send.mockResolvedValueOnce({ success: true, session: present })
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(
        await screen.findByRole('button', { name: 'Sign out' })
      ).toBeEnabled()
      expect(send).toHaveBeenLastCalledWith({ action: 'openWebSignIn' })
      expect(send).toHaveBeenCalledTimes(3)
    }
  }
)

it.each(['success', 'error absent', 'error retained'] as const)(
  'settles sign-out %s without popup cleanup',
  async outcome => {
    const retained = outcome === 'error retained'
    const held = deferred<object>()
    send.mockResolvedValueOnce(present).mockReturnValueOnce(held.promise)
    mount()
    const button = await screen.findByRole('button', { name: 'Sign out' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toBeDisabled()
    expect(send).toHaveBeenCalledTimes(2)
    await act(async () =>
      held.resolve(
        outcome === 'success'
          ? { success: true, session: absent }
          : {
              success: false,
              outcome: 'error',
              session: retained
                ? { ...present, observationFailed: true }
                : absent,
            }
      )
    )
    if (retained) {
      const retry = await screen.findByRole('button', { name: 'Retry' })
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
      send.mockResolvedValueOnce({ success: true, session: absent })
      fireEvent.click(retry)
    }
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(send.mock.calls).toEqual([
      [{ action: 'getAuthSession' }],
      ...Array.from({ length: retained ? 2 : 1 }, () => [
        { action: 'signOut' },
      ]),
    ])
  }
)

it('settles an unconfirmed observation with a retry instead of a signed-out card', async () => {
  send
    .mockResolvedValueOnce({ ...absent, observationFailed: true })
    .mockResolvedValueOnce(present)
  mount()
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(
    screen.queryByRole('button', { name: 'Sign in' })
  ).not.toBeInTheDocument()
  fireEvent.click(retry)
  expect(
    await screen.findByRole('button', { name: 'Sign out' })
  ).toBeInTheDocument()
})

it('allows sign-out immediately after a notification even while the old query is pending', async () => {
  send
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce({ success: true, session: absent })
  mount()
  await notify(present)
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeEnabled()
  expect(send).toHaveBeenLastCalledWith({ action: 'signOut' })
})

it('ignores late sign-out failure after another account is confirmed', async () => {
  let fail!: (error: Error) => void
  send.mockResolvedValueOnce(present).mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject
      })
  )
  mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
  await notify({ ...present, user: { ...present.user, id: 'other' } })
  await act(async () => fail(new Error('offline')))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
})

it('discards an observation after its popup has unmounted', async () => {
  const held = deferred<AuthSessionView>()
  send.mockReturnValueOnce(held.promise).mockResolvedValueOnce(absent)
  mount().unmount()
  mount()
  await screen.findByRole('button', { name: 'Sign in' })
  await act(async () => held.resolve(present))
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  expect(
    screen.queryByRole('button', { name: 'Sign out' })
  ).not.toBeInTheDocument()
})
