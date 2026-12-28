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

it('explains how to translate beside the article and turn off reading aids', () => {
  render(<WordLookupHelpPage />)
  expect(screen.getByText('Translate sentence').closest('p')).toHaveTextContent(
    /send the sentence to the side panel.*Sign in.*AI access/
  )
  expect(screen.getByText('Close side panel').closest('p')).toHaveTextContent(
    /toolbar icon.*Close side panel.*Highlight looked-up words/
  )
  expect(
    screen.getByText(/anonymous lookups are not saved/i)
  ).toHaveTextContent('without an account')
  expect(
    screen.getByRole('link', { name: 'Get started with Catglish' })
  ).toHaveAttribute('href', '/help/get-started')
})
