import { render, screen } from '@testing-library/react'
import { setServerLocale } from '@/test-utils/serverIntl'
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

jest.mock('next-intl/server', () =>
  jest.requireActual('@/test-utils/serverIntl')
)

// The auth routes have no language in the URL: the switch sits above the form,
// outside Clerk's widget, and the bar is told the server-resolved language.
describe('AuthPageFrame', () => {
  it('puts the switch above the form and the bar after it', async () => {
    setServerLocale('en')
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
      setServerLocale(locale)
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
