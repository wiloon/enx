import { render, screen } from '@testing-library/react'
import WelcomePage from '../welcome/page'

jest.mock('@/components/welcome/WelcomeGuide', () => ({
  __esModule: true,
  default: (props: {
    fromInstall: boolean
    trialTerms: { status: string; amount?: number; ttlDays?: number }
  }) => (
    <div
      data-testid="welcome-guide"
      data-from-install={String(props.fromInstall)}
      data-trial-status={props.trialTerms.status}
      data-trial-amount={
        props.trialTerms.status === 'terms'
          ? String(props.trialTerms.amount)
          : ''
      }
      data-trial-ttl={
        props.trialTerms.status === 'terms'
          ? String(props.trialTerms.ttlDays)
          : ''
      }
    />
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

const mockLoadTrialTerms = jest.fn()
jest.mock('@/lib/trialTerms', () => ({
  loadTrialTerms: (...args: unknown[]) => mockLoadTrialTerms(...args),
}))

beforeEach(() => {
  mockLoadTrialTerms.mockReset()
  mockLoadTrialTerms.mockResolvedValue({
    status: 'terms',
    amount: 100,
    ttlDays: 30,
  })
})

describe('/welcome page', () => {
  it('passes the loader trial terms to WelcomeGuide', async () => {
    const terms = { status: 'terms' as const, amount: 100, ttlDays: 30 }
    mockLoadTrialTerms.mockResolvedValue(terms)

    render(await WelcomePage({ searchParams: Promise.resolve({}) }))

    expect(mockLoadTrialTerms).toHaveBeenCalled()
    const guide = screen.getByTestId('welcome-guide')
    expect(guide).toHaveAttribute('data-from-install', 'false')
    expect(guide).toHaveAttribute('data-trial-status', 'terms')
    expect(guide).toHaveAttribute('data-trial-amount', '100')
    expect(guide).toHaveAttribute('data-trial-ttl', '30')
  })

  it.each(['en', 'zh'])(
    'mounts the language bar with the rendered %s locale and both offers',
    async (locale) => {
      renderedLocale = locale
      render(await WelcomePage({ searchParams: Promise.resolve({}) }))

      const bar = screen.getByTestId('ui-language-bar')
      expect(bar).toHaveAttribute('data-rendered', locale)
      expect(bar).toHaveAttribute('data-en', 'View this page in English')
      expect(bar).toHaveAttribute('data-zh', '查看中文版')
      expect(bar).toHaveAttribute(
        'data-close',
        locale === 'zh' ? '关闭' : 'Close'
      )
    }
  )

  it('marks fromInstall when src=install', async () => {
    render(
      await WelcomePage({
        searchParams: Promise.resolve({ src: 'install' }),
      })
    )

    expect(screen.getByTestId('welcome-guide')).toHaveAttribute(
      'data-from-install',
      'true'
    )
  })
})
