import { useClerk, useUser } from '@clerk/chrome-extension'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Provider } from 'jotai'
import type { ReactNode } from 'react'
import Login from '@/components/Login'
import SignOutButton from '@/components/SignOutButton'
import { ClerkPopupAuthProvider } from '../popupAuth'

jest.mock('@clerk/chrome-extension', () => ({
  ClerkProvider: ({ children }: { children: ReactNode }) => children,
  useClerk: jest.fn(),
  useUser: jest.fn(),
  useAuth: () => ({ sessionId: 'sess-a' }),
}))

const send = jest.mocked(chrome.runtime.sendMessage)
const signOut = jest.fn()
function session(isLoaded: boolean, isSignedIn: boolean) {
  jest
    .mocked(useUser)
    .mockReturnValue({ isLoaded, isSignedIn, user: null } as ReturnType<
      typeof useUser
    >)
}
function popup() {
  return (
    <Provider>
      <ClerkPopupAuthProvider
        config={{
          provider: 'clerk',
          publishableKey: 'pk_test_x',
          syncHost: 'https://clerk.example',
        }}
      >
        <Login>
          <SignOutButton />
        </Login>
      </ClerkPopupAuthProvider>
    </Provider>
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  session(true, true)
  jest
    .mocked(useClerk)
    .mockReturnValue({ signOut } as unknown as ReturnType<typeof useClerk>)
})

it('signs out without navigation and invalidates open pages only after success', async () => {
  let finish!: () => void
  signOut.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finish = resolve
      })
  )
  send.mockImplementation((_message, callback) => callback({ success: true }))
  const { rerender } = render(popup())
  const button = screen.getByRole('button', { name: 'Sign out' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(signOut).toHaveBeenCalledTimes(1)
  expect(signOut).toHaveBeenCalledWith(expect.any(Function))
  expect(send).not.toHaveBeenCalled()
  session(false, false)
  rerender(popup())
  expect(screen.getByText('Signing out…')).toBeInTheDocument()
  session(true, false)
  await act(async () => finish())
  rerender(popup())
  expect(
    screen.getByRole('button', { name: 'Sign in on the website' })
  ).toBeInTheDocument()
  expect(send).toHaveBeenCalledWith(
    { type: 'accountSignedOut' },
    expect.any(Function)
  )
  expect(send).toHaveBeenCalledTimes(1)
})

it('keeps the website-return card until the SDK confirms a session', async () => {
  session(true, false)
  send.mockResolvedValue({ success: true })
  const { rerender } = render(popup())
  await act(async () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign in on the website' })
    )
  )
  expect(
    screen.getByText('A new tab opens. Reopen this popup after signing in.')
  ).toBeInTheDocument()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith({ action: 'openWebSignIn' })
  session(true, true)
  rerender(popup())
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
})

it('retries Clerk sign-out after failure without sending cleanup', async () => {
  signOut
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined)
  send.mockImplementation((_message, callback) => callback({ success: true }))
  render(popup())
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(send).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(retry))
  expect(signOut).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledTimes(1)
})

it('retries a failed website-open request and waits for Clerk sync', async () => {
  session(true, false)
  send
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ success: true })
  render(popup())
  fireEvent.click(
    screen.getByRole('button', { name: 'Sign in on the website' })
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  expect(
    await screen.findByRole('button', { name: 'Sign in on the website' })
  ).toBeEnabled()
  expect(send.mock.calls).toEqual([
    [{ action: 'openWebSignIn' }],
    [{ action: 'openWebSignIn' }],
  ])
})
