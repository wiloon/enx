import { setRuntimeEnv } from '@/test/runtimeEnv'
import OfflineInstallPage from '../offline/page'
import { render, screen } from '@testing-library/react'
import InstallPage from '../page'

it('leads with the official listing and guides users through permission confirmation and setup', () => {
  render(<InstallPage />)
  expect(
    screen.getByRole('link', { name: 'Open the Catglish listing' })
  ).toHaveAttribute(
    'href',
    'https://chromewebstore.google.com/detail/catglish-learn-english-as/combdcldlodkikjfhjbdbogjlfmnbjkf'
  )
  expect(screen.queryByText(/Search for CATGLISH/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Proceed with caution/)).not.toBeInTheDocument()
  expect(screen.getByText(/In the permissions dialog/)).toHaveTextContent(
    'Add extension'
  )
  expect(screen.getByRole('link', { name: 'Continue setup' })).toHaveAttribute(
    'href',
    '/welcome'
  )
  expect(
    screen.getByRole('link', { name: 'Install manually from a ZIP file' })
  ).toHaveAttribute('href', '/help/install/offline')
  expect(screen.queryByText(/Screenshot coming soon:/)).not.toBeInTheDocument()
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
})

afterEach(() => setRuntimeEnv({}))

it.each([InstallPage, OfflineInstallPage])(
  'keeps extension distribution unavailable in China (%p)',
  (Page) => {
    setRuntimeEnv({ EDITION: 'cn' })
    render(<Page />)
    expect(
      screen.getByText('Browser extension coming soon.')
    ).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  }
)
