import { render, screen, within } from '@testing-library/react'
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
})

it('distinguishes English word lookups from new and existing side panel explanations in the store extension', () => {
  render(<ExplanationLanguageHelpPage />)
  const extension = within(
    screen.getByRole('region', { name: /Chrome Web Store extension/ })
  )
  expect(extension.getByText(/sentence translation/)).toHaveTextContent(
    /next request for a sentence translation or an in-context explanation uses your saved language.*stay signed in/
  )
  expect(extension.getByText(/Existing side panel cards/)).toHaveTextContent(
    'keep the text they already show'
  )
  expect(extension.getByText(/word popover/)).toHaveTextContent(
    /word popover only displays Chinese definitions.*With English selected, a new word lookup shows no definition\. A previously looked-up word may still show its Chinese definition/
  )
})

it('illustrates both website explanation-language controls', () => {
  render(<ExplanationLanguageHelpPage />)
  const figures = screen.getAllByRole('figure')
  expect(figures).toHaveLength(2)
  expect(
    within(figures[0]).getByRole('img', { name: /Settings.*dropdown/i })
  ).toBeVisible()
  expect(
    within(figures[1]).getByRole('img', {
      name: /Word Lookup.*Always explain in English/i,
    })
  ).toBeVisible()
})
