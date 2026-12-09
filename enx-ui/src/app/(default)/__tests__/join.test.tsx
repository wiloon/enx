import { render, screen } from '@testing-library/react'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import JoinPage from '../join/[token]/page'

// The claim page is localised by choice (ADR-106) and follows the ADR-108
// rollout: with UI_LANGUAGES=en it offers no way to Chinese.

jest.mock('next/navigation', () => ({
  usePathname: () => '/join/abc',
  useRouter: () => ({ refresh: jest.fn() }),
}))

jest.mock('@/components/site/SiteHeader', () => ({
  __esModule: true,
  default: () => <header data-testid="site-header" />,
}))

jest.mock('@/components/beta/BetaJoin', () => ({
  __esModule: true,
  default: ({ token }: { token: string }) => (
    <div data-testid="beta-join" data-token={token} />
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

beforeEach(() => {
  renderedLocale = 'en'
  window.localStorage.clear()
  Object.defineProperty(window.navigator, 'languages', {
    value: ['zh-CN'],
    configurable: true,
  })
})

afterEach(() => setRuntimeEnv({}))

const renderJoin = async (token = 'abc') =>
  render(await JoinPage({ params: Promise.resolve({ token }) }))

describe('/join/[token] page', () => {
  it('passes the decoded token to the claim page', async () => {
    await renderJoin('a%20b')
    expect(screen.getByTestId('beta-join')).toHaveAttribute('data-token', 'a b')
  })

  it('shows the site header', async () => {
    await renderJoin()
    expect(screen.getByTestId('site-header')).toBeInTheDocument()
  })

  it('offers Chinese to a Chinese browser when both languages are offered', async () => {
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en,zh' })
    await renderJoin()
    expect(
      await screen.findByRole('button', { name: '查看中文版' })
    ).toBeInTheDocument()
  })

  it('shows no language bar when only English is offered', async () => {
    setRuntimeEnv({ ENX_UI_LANGUAGES: 'en' })
    await renderJoin()
    expect(screen.getByTestId('beta-join')).toBeInTheDocument()
    expect(screen.queryByTestId('ui-language-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: '查看中文版' })).toBeNull()
  })
})
