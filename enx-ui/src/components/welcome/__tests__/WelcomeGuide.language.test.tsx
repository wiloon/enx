import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { NextIntlClientProvider } from 'next-intl'
import WelcomeGuide from '../WelcomeGuide'
import { useAuthContext } from '@/auth/context'
import { apiService } from '@/services/api'
import en from '../../../../messages/en.json'
import zh from '../../../../messages/zh.json'
import { setRuntimeEnv } from '@/test/runtimeEnv'
import type { TrialTerms } from '@/lib/trialTerms'
import type { UiLanguage } from '@/lib/uiLanguage'

// The guide with the real message files: both languages walk the same steps,
// and switching language in place keeps the step state (ADR-106).

jest.mock('@/services/api', () => ({
  apiService: {
    getPreferences: jest.fn(),
    updatePreferences: jest.fn(),
    getStatsOverview: jest.fn(),
  },
}))
jest.mock('@/auth/context', () => ({ useAuthContext: jest.fn() }))
jest.mock('@/lib/navigation', () => ({ navigateFully: jest.fn() }))

// The route refresh re-renders the page in the language the cookie now holds;
// the harness below stands in for the server doing so.
const bridge: { setLanguage: (language: UiLanguage) => void } = {
  setLanguage: () => {},
}
const mockPush = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
    refresh: () => {
      const match = /catglish_ui_language=(\w+)/.exec(document.cookie)
      if (match) bridge.setLanguage(match[1] as UiLanguage)
    },
  }),
  usePathname: () => '/welcome',
}))

const MESSAGES = { en, zh }

function Harness({
  initial,
  trialTerms,
}: {
  initial: UiLanguage
  trialTerms: TrialTerms
}) {
  const [language, set] = useState<UiLanguage>(initial)
  useEffect(() => {
    bridge.setLanguage = set
  }, [set])
  return (
    <NextIntlClientProvider locale={language} messages={MESSAGES[language]}>
      <QueryClientProvider client={new QueryClient()}>
        <WelcomeGuide fromInstall={false} pollMs={20} trialTerms={trialTerms} />
      </QueryClientProvider>
    </NextIntlClientProvider>
  )
}

function installExtension(isOnToolbar: boolean) {
  const sendMessage = jest.fn((_id, message, cb) => {
    cb(
      message.type === 'enx:status'
        ? { ok: true, version: '1.0.0', isOnToolbar }
        : { ok: true }
    )
  })
  ;(global as unknown as { chrome?: unknown }).chrome = {
    runtime: { sendMessage },
  }
}

const renderGuide = async (
  initial: UiLanguage,
  trialTerms: TrialTerms = { status: 'unknown' }
) => {
  await act(async () => {
    render(<Harness initial={initial} trialTerms={trialTerms} />)
  })
}

beforeEach(() => {
  mockPush.mockClear()
  setRuntimeEnv({
    ENX_EXTENSION_ID: 'test-ext-id',
    ENX_EXTENSION_WEB_STORE_URL: '',
  })
  localStorage.clear()
  sessionStorage.clear()
  document.cookie = 'catglish_ui_language=; Max-Age=0; Path=/'
  ;(useAuthContext as jest.Mock).mockReturnValue({
    isLoaded: true,
    isSignedIn: false,
    subject: null,
  })
  const html = document.documentElement
  html.removeAttribute('data-enx-learning')
  html.removeAttribute('data-enx-looked-up')
  Object.defineProperty(window.navigator, 'languages', {
    value: ['en-US'],
    configurable: true,
  })
})

const stepOf = (title: string) =>
  screen.getByText(title, { selector: 'li > div > p' }).closest('li')!

describe('WelcomeGuide in Chinese', () => {
  it('leaves by Skip setup to the Chinese home page and links the logo there, keeping the choice', async () => {
    installExtension(false)
    await renderGuide('zh')
    fireEvent.click(screen.getByRole('button', { name: '跳过设置' }))
    expect(mockPush).toHaveBeenLastCalledWith('/zh')
    expect(document.querySelector('header a[href="/zh"]')).not.toBeNull()
    expect(document.cookie).not.toContain('catglish_ui_language=en')
  })

  it.each([
    ['zh', '/', '跳过设置'],
    ['en', '/en', 'Skip setup'],
  ] as const)(
    'on a Chinese-default deployment rendered in %s, the logo and Skip setup go to %s',
    async (language, home, skip) => {
      setRuntimeEnv({
        ENX_EXTENSION_ID: 'test-ext-id',
        ENX_EXTENSION_WEB_STORE_URL: '',
        UI_DEFAULT_LANGUAGE: 'zh',
      })
      installExtension(false)
      await renderGuide(language)
      expect(document.querySelector(`header a[href="${home}"]`)).not.toBeNull()
      fireEvent.click(screen.getByRole('button', { name: skip }))
      expect(mockPush).toHaveBeenLastCalledWith(home)
    }
  )

  it('keeps an existing zh choice when leaving by Skip setup', async () => {
    document.cookie = 'catglish_ui_language=zh; Path=/'
    installExtension(false)
    await renderGuide('zh')
    fireEvent.click(screen.getByRole('button', { name: '跳过设置' }))
    expect(document.cookie).toContain('catglish_ui_language=zh')
  })

  it('records the skip and lands on the Chinese home when a signed-in visitor clicks the logo', async () => {
    document.cookie = 'catglish_ui_language=zh; Path=/'
    ;(useAuthContext as jest.Mock).mockReturnValue({
      isLoaded: true,
      isSignedIn: true,
      subject: 'account-a',
    })
    ;(apiService.getPreferences as jest.Mock).mockResolvedValue({
      success: true,
      data: { onboardingCompleted: false },
    })
    ;(apiService.updatePreferences as jest.Mock).mockResolvedValue({
      success: true,
      data: { onboardingCompleted: true },
    })
    installExtension(false)
    await renderGuide('zh')
    const logo = document.querySelector('header a[href="/zh"]')!
    await act(async () => {
      fireEvent.click(logo)
    })
    expect(apiService.updatePreferences).toHaveBeenCalledWith({
      onboardingCompleted: true,
    })
    expect(mockPush).toHaveBeenLastCalledWith('/zh')
    expect(document.cookie).toContain('catglish_ui_language=zh')
  })

  it('shows the Chinese titles, status labels and Chrome control names', async () => {
    installExtension(false)
    await renderGuide('zh')

    expect(
      await screen.findByRole('heading', { name: '欢迎使用 Catglish' })
    ).toBeInTheDocument()
    const pin = stepOf('固定 Catglish 图标')
    expect(within(pin).getByLabelText('当前步骤')).toBeInTheDocument()
    expect(
      within(stepOf('Catglish 扩展已安装')).getByLabelText('已完成')
    ).toBeInTheDocument()
  })

  it.each([
    [
      { status: 'terms', amount: 100, ttlDays: 30 } as TrialTerms,
      '含 100 个免费 AI 积分，有效期 30 天。',
    ],
    [{ status: 'unknown' } as TrialTerms, '含免费 AI 积分，助你快速上手。'],
  ])('words the trial terms %j in Chinese', async (terms, sentence) => {
    installExtension(true)
    await renderGuide('zh', terms)
    await screen.findByText('Catglish 扩展已安装')
    expect(
      within(stepOf('创建免费账号')).getByText(sentence)
    ).toBeInTheDocument()
  })

  it('leaves the credits line out when the trial is off', async () => {
    installExtension(true)
    await renderGuide('zh', { status: 'off' })
    await screen.findByText('Catglish 扩展已安装')
    expect(
      within(stepOf('创建免费账号')).queryByText(/免费 AI 积分/)
    ).toBeNull()
  })
})

describe('the /welcome header switch', () => {
  it('is offered when both languages are', async () => {
    installExtension(false)
    await renderGuide('en')
    expect(document.querySelector('header button')).not.toBeNull()
  })

  it('is absent with English only offered', async () => {
    setRuntimeEnv({
      ENX_EXTENSION_ID: 'test-ext-id',
      ENX_EXTENSION_WEB_STORE_URL: '',
      ENX_UI_LANGUAGES: 'en',
    })
    installExtension(false)
    await renderGuide('en')
    await screen.findByText('Catglish extension installed')
    expect(document.querySelector('header button')).toBeNull()
    expect(screen.queryByText(/简体中文/)).toBeNull()
  })
})

describe('switching the language on /welcome', () => {
  it('re-renders the same step in the other language and keeps the choice', async () => {
    installExtension(false)
    await renderGuide('en')
    await screen.findByText('Catglish extension installed')

    // Skip the pin step: the guide moves on to turning Catglish on.
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(stepOf('Turn on Catglish')).toHaveAttribute('aria-current', 'step')

    fireEvent.click(screen.getByRole('button', { name: /简体中文/ }))

    expect(document.cookie).toContain('catglish_ui_language=zh')
    expect(stepOf('开启 Catglish')).toHaveAttribute('aria-current', 'step')
    expect(
      within(stepOf('固定 Catglish 图标')).getByLabelText('已跳过')
    ).toBeInTheDocument()
  })
})
