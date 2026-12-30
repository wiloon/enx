import { render, screen } from '@testing-library/react'
import ExplanationLanguageHelpPage from '../page'
import { setRuntimeEnv } from '@/test/runtimeEnv'

const text = () => document.body.textContent ?? ''

it('links the website controls that save the explanation language', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Switch explanations between Chinese and English',
    })
  ).toBeInTheDocument()
  expect(text()).toContain('Always explain in English')
  expect(text()).toContain('Always explain in Chinese')
  expect(screen.getByRole('link', { name: 'Word Lookup' })).toHaveAttribute(
    'href',
    '/lookup'
  )
  expect(text()).toContain('Explanations')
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

it('distinguishes the temporary website switch from the account setting', () => {
  render(<ExplanationLanguageHelpPage />)
  expect(screen.getByText(/current visit/)).toHaveTextContent(
    /中 \/ EN.*current visit.*saved setting/
  )
  expect(screen.getByText(/New requests from the extension/)).toHaveTextContent(
    'use the saved language'
  )
  expect(screen.getByText(/Existing side panel cards/)).toHaveTextContent(
    'keep the text they already show'
  )
})

it('keeps the screenshot hook for the website Settings dropdown', () => {
  render(<ExplanationLanguageHelpPage />)
  const figures = screen.getAllByRole('figure')
  expect(figures).toHaveLength(1)
  expect(figures[0]).toHaveAttribute(
    'data-screenshot',
    'explanation-language/settings-dropdown.png'
  )
  expect(figures[0].querySelector('figcaption')).toHaveTextContent(
    'Explanation language dropdown'
  )
})
