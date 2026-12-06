import { useEffect, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { useAuthContext } from '../context'
import { getAuthAdapter } from '..'

// The selector module also imports the Clerk adapter; the SDK stays out of
// these tests, which never select it.
jest.mock('@clerk/nextjs/server', () => ({ clerkMiddleware: jest.fn() }))
jest.mock('@clerk/nextjs', () => ({ ClerkProvider: jest.fn() }))

// ADR-113: the public review phase runs with no identity provider. The
// adapter is selected the way production selects it, from the runtime
// EDITION and AUTH_PROVIDER.
const ORIGINAL = { ...process.env }

beforeEach(() => {
  process.env.EDITION = 'cn'
  process.env.AUTH_PROVIDER = 'none'
})

afterEach(() => {
  process.env = { ...ORIGINAL }
})

function Consumer() {
  const auth = useAuthContext()
  const [token, setToken] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    void auth.getToken().then(setToken)
  }, [auth])
  return (
    <p data-testid="state">
      {String(auth.isLoaded)}|{String(auth.isSignedIn)}|{String(auth.user)}|
      {String(token)}
    </p>
  )
}

it('provides a loaded, signed-out context with no user and no token', async () => {
  const { Provider } = getAuthAdapter()
  render(
    <Provider language="zh">
      <Consumer />
    </Provider>
  )
  await waitFor(() =>
    expect(screen.getByTestId('state')).toHaveTextContent(
      'true|false|null|null'
    )
  )
})

it('renders no identity-provider component around its children', () => {
  const { Provider } = getAuthAdapter()
  const { container } = render(
    <Provider language="en">
      <span>child</span>
    </Provider>
  )
  expect(container.innerHTML).toBe('<span>child</span>')
})

it('is not selectable in the global edition', () => {
  process.env.EDITION = 'global'
  expect(() => getAuthAdapter()).toThrow(/AUTH_PROVIDER/)
})
