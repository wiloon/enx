import '@/test-utils/catalogLabels'
import { fireEvent, screen, within } from '@testing-library/react'
import HelpLayout from '../layout'
import { renderWithIntl } from '@/test-utils/intl'
import type { UiLanguage } from '@/lib/uiLanguage'

jest.mock('@/auth/context', () =>
  jest.requireActual('@/test-utils/signedOutAuth')
)

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)

// The shell's header and footer read UI messages (ADR-096).
async function renderShell(locale: UiLanguage = 'en') {
  renderWithIntl(
    <HelpLayout>
      <h1>Test guide</h1>
    </HelpLayout>,
    locale
  )
  await screen.findByRole('link', { name: /^(Add to Chrome|添加到 Chrome)$/ })
}

it('keeps the guide content in the help shell', async () => {
  await renderShell()
  expect(
    within(screen.getByRole('main')).getByRole('heading', {
      name: 'Test guide',
    })
  ).toBeInTheDocument()
})

it('keeps guides and the app reachable from the public help shell', async () => {
  await renderShell()
  const nav = screen.getByRole('navigation', { name: 'Help guides' })
  expect(within(nav).getByRole('link', { name: 'Help home' })).toHaveAttribute(
    'href',
    '/help'
  )
  expect(
    within(nav).getByRole('link', { name: 'Manual installation' })
  ).toHaveAttribute('href', '/help/install/offline')
  expect(
    within(nav).getByRole('link', { name: 'Explanation language' })
  ).toHaveAttribute('href', '/help/explanation-language')
  expect(
    within(nav).getByRole('link', { name: 'Word lookup' })
  ).toHaveAttribute('href', '/help/word-lookup')
  expect(
    within(nav).getByRole('link', { name: 'Saved links' })
  ).toHaveAttribute('href', '/help/saved-links')
  expect(within(nav).getByRole('link', { name: 'Go to app' })).toHaveAttribute(
    'href',
    '/app'
  )
})

it('opens only one feedback dialog when a second trigger is activated by keyboard', async () => {
  await renderShell()
  const [helpTrigger] = within(screen.getByRole('main')).getAllByRole(
    'button',
    { name: 'Send Help feedback' }
  )
  // Enter on a focused button activates it as a click.
  helpTrigger.focus()
  fireEvent.click(helpTrigger)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  const footerTrigger = within(screen.getByRole('contentinfo')).getByRole(
    'button',
    { name: 'Send feedback', hidden: true }
  )
  footerTrigger.focus()
  fireEvent.click(footerTrigger)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

it.each(['en', 'zh'] as const)(
  'ends the page with the English Help feedback button under the %s provider',
  async (locale) => {
    await renderShell(locale)
    const main = within(screen.getByRole('main'))
    const prompt = main.getByText('Something unclear or broken?')
    const entry = main.getByRole('button', { name: 'Send Help feedback' })
    const heading = main.getByRole('heading', { name: 'Test guide' })
    expect(
      heading.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      prompt.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  }
)
