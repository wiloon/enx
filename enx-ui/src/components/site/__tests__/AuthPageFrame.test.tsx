import { render, screen } from '@testing-library/react'
import AuthPageFrame from '../AuthPageFrame'

jest.mock('@/components/site/UiLanguageSwitch', () => ({
  __esModule: true,
  default: () => <div data-testid="ui-language-switch" />,
}))

jest.mock('@/components/site/ServerLanguageSync', () => ({
  __esModule: true,
  default: ({ language }: { language: string }) => (
    <div data-testid="sync" data-language={language} />
  ),
}))

jest.mock('@/components/site/UiLanguageBar', () => ({
  __esModule: true,
  default: (props: {
    prompts: Record<string, string>
    closeLabel: string
    renderedLocale: string
  }) => (
    <div
      data-testid="ui-language-bar"
      data-rendered={props.renderedLocale}
      data-close={props.closeLabel}
      data-en={props.prompts.en}
      data-zh={props.prompts.zh}
    />
  ),
}))

let renderedLocale = 'en'
jest.mock('next-intl/server', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const messages = {
    en: require('../../../../messages/en.json'),
    zh: require('../../../../messages/zh.json'),
  }
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    getLocale: async () => renderedLocale,
    getTranslations: async ({
      locale,
      namespace,
    }: {
      locale?: 'en' | 'zh'
      namespace: 'UiLanguageBar'
    }) => {
      const lang = (locale ?? renderedLocale) as 'en' | 'zh'
      return (key: string) =>
        (messages[lang][namespace] as Record<string, string>)[key]
    },
  }
})

// The auth routes have no language in the URL: the switch sits above the form,
// outside Clerk's widget, and the bar is told the server-resolved language.
describe('AuthPageFrame', () => {
  it('puts the switch above the form and the bar after it', async () => {
    renderedLocale = 'en'
    render(await AuthPageFrame({ children: <div data-testid="form" /> }))
    const switchEl = screen.getByTestId('ui-language-switch')
    const form = screen.getByTestId('form')
    const bar = screen.getByTestId('ui-language-bar')
    expect(
      switchEl.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      form.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(form.parentElement).toBe(switchEl.parentElement?.parentElement)
  })

  it.each(['en', 'zh'])(
    'hands the bar the rendered %s locale and both offers',
    async (locale) => {
      renderedLocale = locale
      render(await AuthPageFrame({ children: <div /> }))
      const bar = screen.getByTestId('ui-language-bar')
      expect(bar).toHaveAttribute('data-rendered', locale)
      expect(screen.getByTestId('sync')).toHaveAttribute(
        'data-language',
        locale
      )
      expect(bar).toHaveAttribute('data-en', 'View this page in English')
      expect(bar).toHaveAttribute('data-zh', '查看中文版')
      expect(bar).toHaveAttribute(
        'data-close',
        locale === 'zh' ? '关闭' : 'Close'
      )
    }
  )
})
