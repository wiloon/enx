import { render, screen, within } from '@testing-library/react'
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

it('explains version-specific reading and account requirements', () => {
  render(<WordLookupHelpPage />)
  const reading = within(
    screen.getByRole('region', { name: 'Turn on reading' })
  )
  expect(reading.getByText(/never signed in/)).toHaveTextContent(
    /never signed in.*dictionary lookups.*daily limit/
  )
  expect(
    reading.getByText('Sign in', { selector: 'strong' }).closest('p')
  ).toHaveTextContent(
    /sign in again.*Sign in in the toolbar popup.*website.*reopen the popup/i
  )
  expect(reading.getByText(/In version 0\.7\.0/)).toHaveTextContent(
    /Sign in on the website.*before turning on reading/
  )
  expect(screen.getByText(/lookups aren’t saved/)).toHaveTextContent(
    /Word List.*Know It.*lookup highlighting.*account/
  )
  expect(screen.getByText('Report a problem').closest('li')).toHaveTextContent(
    /eligible definitions.*account.*In version 0\.7\.0/
  )
  expect(screen.getByRole('figure')).toHaveTextContent(/version 0\.7\.0/)
})

it('explains how to translate beside the article and turn off reading aids', () => {
  render(<WordLookupHelpPage />)
  expect(screen.getByText('Translate sentence').closest('p')).toHaveTextContent(
    /whole sentence.*side panel/
  )
  expect(
    screen.getByText('Sentence translation').closest('p')
  ).toHaveTextContent(/In version 0\.7\.0.*icon.*Sentence translation/)
  expect(screen.getByText(/Sign in to translate/)).toHaveTextContent(
    /Sign in to translate sentences and phrases/
  )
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
