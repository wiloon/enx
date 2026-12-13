import { render, screen } from '@testing-library/react'
import ExplanationLanguageHelpPage from '../page'

const text = () => document.body.textContent ?? ''

it('names the h1 and the three controls that save the explanation language', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Switch explanations between Chinese and English',
    })
  ).toBeInTheDocument()
  expect(text()).toContain('Always explain in English')
  expect(text()).toContain('Always explain in Chinese')
  expect(text()).toContain('Explanations')
  expect(text()).toContain('Explanation language')
  expect(text()).toContain('Settings')
  expect(screen.getByRole('link', { name: /data sources/i })).toHaveAttribute(
    'href',
    '/data-sources'
  )
})

it('says the first value comes from the browser language', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(text()).toMatch(
    /browser language[\s\S]*Chinese for a Chinese browser, English otherwise/
  )
})

it('says English mode never falls back to Chinese', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(text()).toContain('Chinese is never shown as a fallback')
})

it('says the popover can look a missing word up with AI', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(text()).toContain('Look up unknown words with AI automatically')
  expect(text()).toContain('Look up with AI')
})

it('says the 中 / EN switch changes neither the saved setting, the Word List nor the sentence card', () => {
  render(<ExplanationLanguageHelpPage />)
  const temporary = screen.getByText(/does not change the saved setting/)
  expect(temporary).toHaveTextContent('中 / EN')
  expect(temporary).toHaveTextContent('Word List')
  expect(temporary).toHaveTextContent('sentence card')
})

it('keeps one screenshot placeholder per figure', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(document.querySelectorAll('figure').length).toBe(2)
})
