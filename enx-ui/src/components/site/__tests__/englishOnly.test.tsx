import { fireEvent, screen, within } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/intl'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import { LegalPage } from '../LegalPage'
import SiteFooter from '../SiteFooter'
import SiteHeader from '../SiteHeader'

// ADR-108: with UI_LANGUAGES=en the site offers no way to Chinese. The
// bilingual setup is the baseline each case is compared with.

jest.mock('next/navigation', () =>
  jest.requireActual('@/test-utils/navigation')
)
jest.mock('@/auth/context', () => ({
  useAuthContext: () => ({ isLoaded: true, isSignedIn: false }),
}))
jest.mock('@/hooks/useExtensionStatus', () => ({
  useExtensionStatus: () => 'not-installed',
}))

afterEach(() => setRuntimeEnv({}))

const legalPage = () =>
  renderWithIntl(
    <LegalPage title="Terms" intro="Intro" locale="en" enHref="/terms">
      body
    </LegalPage>
  )

describe('with both languages offered', () => {
  it('shows the header switch, the menu switch, the footer link and the legal-page link', () => {
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en,zh' })
    legalPage()
    // Header bar, footer and legal page title.
    expect(screen.getByRole('button', { name: /中文/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '中文条款' })).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Read this page in Chinese' })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByRole('group', { name: 'Language' })).toBeInTheDocument()
  })
})

describe('with English only offered', () => {
  beforeEach(() => setRuntimeEnv({ ENX_UI_LANGUAGES: 'en' }))

  it('hides the desktop header switch', () => {
    renderWithIntl(<SiteHeader />)
    expect(screen.queryByRole('button', { name: /中文/ })).toBeNull()
  })

  it('hides the switch in the open mobile menu', () => {
    renderWithIntl(<SiteHeader />)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.getByRole('navigation', { name: 'Menu' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Language' })).toBeNull()
    expect(screen.queryByText(/中文|简体/)).toBeNull()
  })

  it('leaves no empty list item in the open mobile menu', () => {
    renderWithIntl(<SiteHeader />)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const items = within(
      screen.getByRole('navigation', { name: 'Menu' })
    ).getAllByRole('listitem')
    for (const item of items) expect(item).not.toBeEmptyDOMElement()
  })

  it('hides the footer link to the other-language terms', () => {
    renderWithIntl(<SiteFooter />)
    expect(screen.queryByRole('link', { name: '中文条款' })).toBeNull()
    expect(
      screen.getByRole('link', { name: 'Terms of Service' })
    ).toHaveAttribute('href', '/terms')
  })

  it('hides the other-language link beside a legal page title', () => {
    legalPage()
    expect(
      screen.queryByRole('link', { name: 'Read this page in Chinese' })
    ).toBeNull()
    expect(screen.getByRole('heading', { name: 'Terms' })).toBeInTheDocument()
  })
})
