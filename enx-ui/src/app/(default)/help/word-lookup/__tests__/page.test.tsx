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
  expect(
    screen.getByText('Sentence translation').closest('p')
  ).toHaveTextContent(/whole sentence.*side panel/)
  expect(
    screen.getByText('Translate selection').closest('p')
  ).toHaveTextContent(
    /Select a complete sentence.*click Translate selection.*confirm.*result.*side panel/
  )
  expect(screen.getByText(/original article text/)).toHaveTextContent(
    'stays in place'
  )
  expect(screen.getByText('Close side panel').closest('p')).toHaveTextContent(
    /toolbar icon.*Close side panel.*Highlight looked-up words/
  )
  expect(screen.getByText(/Previously looked-up words/)).toHaveTextContent(
    'underlined'
  )
  expect(
    screen.getByRole('link', { name: 'Get started with Catglish' })
  ).toHaveAttribute('href', '/help/get-started')
})
