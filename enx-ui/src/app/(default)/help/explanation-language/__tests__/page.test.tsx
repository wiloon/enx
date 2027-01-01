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

it('explains temporary and saved languages in the extension', () => {
  render(<ExplanationLanguageHelpPage />)
  const extension = within(
    screen.getByRole('region', { name: /extension/i })
  )
  expect(extension.getByText('中 / EN').closest('p')).toHaveTextContent(
    /Chinese and English definitions.*中 \/ EN.*current page only.*Reloading.*clears.*without saving/
  )
  expect(extension.getByText(/switch back to/)).toHaveTextContent(
    /signed in.*switch back to your saved language.*clears the temporary choice.*follows your account preference right away/
  )
  expect(
    extension.getByText('Translate sentence').closest('p')
  ).toHaveTextContent(
    /uses your temporary choice.*saved language otherwise/
  )
  expect(extension.getByText(/Existing side panel cards/)).toHaveTextContent(
    'keep the text they already show'
  )
  expect(
    extension.getByText('Always explain in English').closest('p')
  ).toHaveTextContent(
    /Sign in to save.*Always explain in English or Always explain in Chinese/
  )
  expect(extension.getByText('Options').closest('p')).toHaveTextContent(
    /Options.*Explanations.*Explanation language.*Show explanation language switches.*account/
  )
  expect(extension.getByText(/In version 0\.7\.0/)).toHaveTextContent(
    /In version 0\.7\.0, the word popover shows only Chinese definitions.*use the website/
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
