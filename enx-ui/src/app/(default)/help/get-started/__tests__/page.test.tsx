import { render, screen } from '@testing-library/react'
import GetStartedPage from '../page'

it('explains pinning and a user-initiated first lookup', () => {
  render(<GetStartedPage />)
  expect(
    screen.getByRole('heading', { level: 1, name: 'Get started with Catglish' })
  ).toBeInTheDocument()
  expect(screen.getByText(/Click the puzzle-piece/)).toHaveTextContent(
    'pin next to Catglish'
  )
  expect(screen.getByRole('link', { name: 'Open Welcome' })).toHaveAttribute(
    'href',
    '/welcome'
  )
  const sample = screen.getByRole('link', { name: 'open the sample article' })
  expect(sample).toHaveAttribute('href', '/reader/sample')
  expect(sample.closest('p')).toHaveTextContent('Read with Catglish')
  expect(screen.getByText(/Click a word you/)).toHaveTextContent(
    'dictionary definition'
  )
  expect(
    screen.getByText(/On another supported English article/)
  ).toHaveTextContent('Read with Catglish')
  expect(screen.getAllByText(/Screenshot coming soon:/)).toHaveLength(2)
  expect(screen.getByText(/Screenshot coming soon:.*pin/i)).toBeVisible()
  expect(
    screen.getByText(/Screenshot coming soon:.*Read with Catglish/i)
  ).toBeVisible()
  expect(screen.getByRole('img', { name: /word popover/i })).toHaveAttribute(
    'src',
    '/help/get-started/word-lookup.png'
  )
})

it('explains reading with or without an account in each extension version', () => {
  render(<GetStartedPage />)
  expect(
    screen.getByText('Sign in', { selector: 'strong' }).closest('p')
  ).toHaveTextContent(/toolbar.*Sign in.*website.*reopen the popup/i)
  expect(screen.getByText(/In version 0\.7\.0, choose/)).toHaveTextContent(
    /Sign in on the website.*before turning on reading/
  )
  expect(screen.getByText(/never signed in/)).toHaveTextContent(
    /never signed in.*Read with Catglish.*dictionary.*daily limit.*sign in again/i
  )
  expect(screen.getByText(/lookups aren’t saved/)).toHaveTextContent(
    /Word List.*Know It.*highlighting.*sentence and phrase translation.*account/i
  )
  expect(screen.getByText('Translate sentence').closest('p')).toHaveTextContent(
    /Translate sentence.*whole sentence.*side panel/
  )
  expect(screen.getByText(/In version 0\.7\.0, look for/)).toHaveTextContent(
    /Sentence translation icon/
  )
  expect(
    screen.getByText(/version 0\.7\.0/i, { selector: 'figcaption' })
  ).toBeVisible()
})

it('links the first lookup to the word popover guide', () => {
  render(<GetStartedPage />)
  const guide = screen.getByRole('link', {
    name: 'Look up words while reading',
  })
  expect(guide).toHaveAttribute('href', '/help/word-lookup')
  expect(guide.parentElement).toHaveTextContent(
    'translate a sentence or selection'
  )
})
