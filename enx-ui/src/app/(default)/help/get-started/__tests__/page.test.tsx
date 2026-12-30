import { render, screen } from '@testing-library/react'
import GetStartedPage from '../page'

it('explains pinning, sign-in and a user-initiated first lookup', () => {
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
  expect(
    screen.getByText('Sign in on the website').closest('p')
  ).toHaveTextContent(/toolbar.*Sign in on the website.*new tab/i)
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
