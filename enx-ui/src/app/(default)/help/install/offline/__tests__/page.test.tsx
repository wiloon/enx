import { render, screen, within } from '@testing-library/react'
import { SITE } from '@/lib/site'
import OfflineInstallPage from '../page'

jest.mock('@/lib/site', () => ({
  SITE: { ...jest.requireActual('@/lib/site').SITE },
}))
const original = { ...SITE }
afterEach(() => Object.assign(SITE, original))

it('recommends the ZIP with the fixed extension ID and identifies files to skip', () => {
  render(<OfflineInstallPage />)
  const download = within(
    screen.getByRole('region', { name: /Download the extension ZIP/ })
  )
  expect(download.getByText(/Expand/)).toHaveTextContent(
    /download .*catglish-<version>\.zip.*chrome-v0\.8\.0.*catglish-0\.8\.0\.zip/
  )
  expect(download.getByText(/fixed extension ID/)).toHaveTextContent(
    /website can recognise the extension.*stays connected after updates/
  )
  expect(download.getByText(/Do not install/)).toHaveTextContent(
    /catglish-<version>-webstore\.zip.*only for uploading to the Chrome Web Store/
  )
  expect(download.getByText(/Do not download/)).toHaveTextContent(
    'Source code (zip), Source code (tar.gz) or the .sha256 checksum file'
  )
  expect(download.queryByText('enx-<version>.zip')).not.toBeInTheDocument()
})

it('takes users from GitHub release assets to loading an extracted extension', () => {
  render(<OfflineInstallPage />)
  expect(
    screen.getByRole('link', { name: 'Open the GitHub project' })
  ).toHaveAttribute('href', 'https://github.com/wiloon/enx')
  expect(
    screen.getByRole('link', { name: 'Open extension releases' })
  ).toHaveAttribute('href', 'https://github.com/wiloon/enx/releases')
  expect(screen.getByText(/Keep the extracted folder/)).toBeInTheDocument()
  const load = within(screen.getByRole('region', { name: /Load it in Chrome/ }))
  expect(load.getByText('chrome://extensions')).toBeInTheDocument()
  expect(screen.getByText(/Turn on/)).toHaveTextContent('Developer mode')
  expect(screen.getByText(/Click Load unpacked/)).toHaveTextContent(
    'manifest.json'
  )
  expect(
    screen.getByText(/Manually installed extensions do not/)
  ).toHaveTextContent('update automatically')
  expect(screen.queryByText(/Screenshot coming soon:/)).not.toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Read the getting-started guide' })
  ).toHaveAttribute('href', '/help/get-started')
})

it('sends ZIP installers to Welcome and recommends the Store for automatic updates', () => {
  render(<OfflineInstallPage />)
  expect(screen.queryByText(/Welcome may not detect/)).not.toBeInTheDocument()
  expect(screen.queryByText(/for full setup/i)).not.toBeInTheDocument()
  const setup = within(screen.getByRole('region', { name: /Welcome/ }))
  expect(setup.getByText(/open Welcome to finish setup/)).toBeInTheDocument()
  expect(setup.getByRole('link', { name: 'Continue setup' })).toHaveAttribute(
    'href',
    '/welcome'
  )
  const store = screen.getByRole('link', {
    name: 'install from the Chrome Web Store',
  })
  expect(store).toHaveAttribute('href', '/help/install')
  expect(screen.getByText(/This loads Catglish/)).toHaveTextContent(
    'For automatic updates, install from the Chrome Web Store'
  )
})

it('guides users with the published extension ID through a same-folder update', () => {
  render(<OfflineInstallPage />)
  const updates = within(
    screen.getByRole('region', { name: 'Updating a manual installation' })
  )
  expect(updates.getByText(/check the extension ID/)).toHaveTextContent(
    /chrome:\/\/extensions.*check the extension ID.*combdcldlodkikjfhjbdbogjlfmnbjkf/
  )
  expect(
    updates.getByRole('heading', { name: 'If the ID matches' })
  ).toBeInTheDocument()
  expect(
    updates.getByText(/Replace the files in the same folder/)
  ).toHaveTextContent(/same folder.*Reload/)
})

it('guides users with a different extension ID through the one-time upgrade', () => {
  render(<OfflineInstallPage />)
  expect(
    screen.getByRole('heading', { name: 'If the ID is different' })
  ).toBeInTheDocument()
  expect(screen.getByText(/one-time upgrade/)).toHaveTextContent(
    '0.7.0 or earlier'
  )

  const [settings, reload, reconnect, restore] = screen.getAllByRole('listitem')
  expect(settings).toHaveTextContent(
    /Before removing anything, note.*settings.*hover sentence translation.*default/
  )
  expect(reload).toHaveTextContent(
    /Replace the files.*Reload.*two entries.*keep the one with the ID above and remove the other/
  )
  expect(reload).toHaveTextContent(
    /If that ID is missing.*Load unpacked.*new files/
  )
  expect(reconnect).toHaveTextContent(
    /Refresh Welcome.*still cannot connect.*correct ID.*remove that entry.*Load unpacked.*new folder.*refresh Welcome again/
  )
  expect(restore).toHaveTextContent(/Reapply any settings that were reset/)
})

it('uses configured links and product copy while keeping the published ZIP name', () => {
  Object.assign(SITE, {
    githubUrl: 'https://github.com/wiloon/catglish',
    name: 'New Product',
  })
  render(<OfflineInstallPage />)
  expect(
    screen.getByRole('link', { name: 'Open the GitHub project' })
  ).toHaveAttribute('href', 'https://github.com/wiloon/catglish')
  expect(
    screen.getByRole('link', { name: 'Open extension releases' })
  ).toHaveAttribute('href', 'https://github.com/wiloon/catglish/releases')
  expect(screen.getByText('catglish-0.8.0.zip')).toBeInTheDocument()
  expect(screen.getByText(/This loads New Product/)).toBeInTheDocument()
})
