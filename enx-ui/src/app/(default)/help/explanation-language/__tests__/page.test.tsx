import { render, screen } from '@testing-library/react'
import ExplanationLanguageHelpPage from '../page'
import { setRuntimeEnv } from '@/test/runtimeEnv'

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
  expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
    'href',
    '/settings'
  )
  expect(screen.getByRole('link', { name: /data sources/i })).toHaveAttribute(
    'href',
    '/data-sources'
  )
})

it('links Data sources in English when the default UI language is Chinese', () => {
  setRuntimeEnv({ UI_DEFAULT_LANGUAGE: 'zh' })
  render(<ExplanationLanguageHelpPage />)
  expect(screen.getByRole('link', { name: /data sources/i })).toHaveAttribute(
    'href',
    '/en/data-sources'
  )
  setRuntimeEnv({})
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
  expect(
    screen.getByText(/English Wiktionary has no entry for a word/)
  ).toHaveTextContent(
    /word popover can look it up with AI for an account with AI access/
  )
})

it('says the 中 / EN switch changes neither the saved setting, the Word List nor the sentence card', () => {
  render(<ExplanationLanguageHelpPage />)
  const temporary = screen.getByText(/does not change the saved setting/)
  expect(temporary).toHaveTextContent('中 / EN')
  expect(temporary).toHaveTextContent(
    /does not change side panel AI \(in-context meanings and the sentence card\) or the Word List/
  )
})

it('keeps one screenshot placeholder per figure', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(document.querySelectorAll('figure').length).toBe(2)
})
