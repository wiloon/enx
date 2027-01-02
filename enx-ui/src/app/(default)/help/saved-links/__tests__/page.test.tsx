import { render, screen } from '@testing-library/react'
import SavedLinksHelpPage from '../page'

it('explains how to save, find, open and remove links', () => {
  render(<SavedLinksHelpPage />)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Save links and find them again',
    })
  ).toBeInTheDocument()

  // Save instructions
  expect(
    screen.getByText(/While signed in to the extension/)
  ).toHaveTextContent(/HTTP or HTTPS.*Save.*Save this link/)
  expect(
    screen.getByText(/Only the link and title are kept/)
  ).toHaveTextContent(/not the article/)

  // Find instructions
  expect(
    screen.getByText(/Opening your saved list requires signing in/)
  ).toBeInTheDocument()
  expect(screen.getByText(/once the card reads/)).toHaveTextContent(
    /Link saved.*View all saved links/
  )
  expect(screen.getByText(/in the website.s sidebar/)).toHaveTextContent(
    /Saved Links/
  )
  expect(
    screen.getByRole('link', { name: 'Open Saved Links' })
  ).toHaveAttribute('href', '/saved')

  // Open instructions
  expect(screen.getByText(/clicking its title/i)).toHaveTextContent(
    /address shown when it has no title/i
  )

  // Rename instructions
  expect(screen.getByText(/pencil button/i)).toHaveTextContent(
    /Enter.*Save.*Escape.*Cancel/i
  )

  // Remove instructions
  const removeItem = screen.getByText(/trash button/i)
  expect(removeItem).toHaveTextContent(/Undo.*few seconds/i)
  expect(removeItem).toHaveTextContent(
    /removing another link or leaving the page/i
  )
  expect(removeItem).toHaveTextContent(/Remove.*without Undo/i)
})
