import { render, screen } from '@testing-library/react'
import SignInPage from '../page'

// ADR-020: assert the post-sign-in redirect the page hands to the selected
// adapter's sign-in body.
jest.mock('@/auth', () => ({
  getAuthAdapter: () => ({
    SignInBody: ({ forceRedirectUrl }: { forceRedirectUrl?: string }) => (
      <div data-testid="sign-in" data-force-redirect={forceRedirectUrl ?? ''} />
    ),
  }),
}))

// The frame (language switch and bar) has its own test.
jest.mock('@/components/site/AuthPageFrame', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

async function renderPage(searchParams: { src?: string }) {
  render(await SignInPage({ searchParams: Promise.resolve(searchParams) }))
  return screen.getByTestId('sign-in')
}

it('sends an extension-initiated sign-in to /extension/connected afterwards', async () => {
  const el = await renderPage({ src: 'extension' })
  expect(el).toHaveAttribute('data-force-redirect', '/extension/connected')
})

it('leaves the redirect to Clerk for a normal web sign-in', async () => {
  const el = await renderPage({})
  expect(el).toHaveAttribute('data-force-redirect', '')
})
