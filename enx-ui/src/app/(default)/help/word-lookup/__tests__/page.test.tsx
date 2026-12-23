import { render, screen } from '@testing-library/react'
import WordLookupHelpPage from '../page'

it('explains how to open, use and dismiss the word popover', () => {
  render(<WordLookupHelpPage />)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Look up words while reading',
    })
  ).toBeInTheDocument()
  expect(screen.getByText(/Alt\+C/)).toHaveTextContent('Option+C')
  expect(screen.getByText(/blank page space/)).toHaveTextContent('Escape')
  expect(screen.getByRole('link', { name: 'Welcome' })).toHaveAttribute(
    'href',
    '/welcome'
  )
  expect(
    screen.getByRole('link', { name: 'Explanation language' })
  ).toHaveAttribute('href', '/help/explanation-language')
})
