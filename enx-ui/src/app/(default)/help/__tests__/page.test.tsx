import { render, screen } from '@testing-library/react'
import HelpPage from '../page'

it('offers installation and first-use guides without an account', () => {
  render(<HelpPage />)
  expect(
    screen.getByRole('heading', { level: 1, name: 'Help' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Install from the Chrome Web Store' })
  ).toHaveAttribute('href', '/help/install')
  expect(
    screen.getByRole('link', { name: 'Install manually from a ZIP file' })
  ).toHaveAttribute('href', '/help/install/offline')
  expect(
    screen.getByRole('link', { name: 'Get started with Catglish' })
  ).toHaveAttribute('href', '/help/get-started')
  expect(
    screen.getByRole('link', { name: 'Look up words while reading' })
  ).toHaveAttribute('href', '/help/word-lookup')
  expect(
    screen.getByRole('link', { name: 'Rephrase into idiomatic English' })
  ).toHaveAttribute('href', '/help/rephrase')
  expect(
    screen.getByRole('link', {
      name: 'Switch explanations between Chinese and English',
    })
  ).toHaveAttribute('href', '/help/explanation-language')
  expect(
    screen.getByRole('link', { name: 'Save links and find them again' })
  ).toHaveAttribute('href', '/help/saved-links')
})

it('links Check setup to /welcome before the guides (ADR-047 #873)', () => {
  render(<HelpPage />)
  const links = screen.getAllByRole('link')
  expect(links[0]).toHaveAccessibleName('Check setup')
  expect(links[0]).toHaveAttribute('href', '/welcome')
})
