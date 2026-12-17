import { PATHNAME_HEADER } from '@/lib/uiLanguage'
import requestConfig from '../request'

// getRequestConfig is the identity here, so the default export is the config
// function itself.
jest.mock('next-intl/server', () => ({
  getRequestConfig: (config: unknown) => config,
}))
jest.mock('next/root-params', () => ({
  locale: jest.fn(async () => undefined),
}))

let pathname: string | undefined
let choice: string | undefined
jest.mock('next/headers', () => ({
  headers: async () => ({
    get: (name: string) =>
      name === PATHNAME_HEADER ? (pathname ?? null) : null,
  }),
  cookies: async () => ({
    get: (name: string) =>
      name === 'catglish_ui_language' && choice ? { value: choice } : undefined,
  }),
}))

type Config = (args: {
  locale?: string
}) => Promise<{ locale: string; messages: unknown }>
const offer = (config: { messages: unknown }) =>
  (config.messages as { UiLanguageBar: { offer: string } }).UiLanguageBar.offer
const configure = () => (requestConfig as unknown as Config)({})

describe('request config outside [locale]', () => {
  const saved = process.env.UI_DEFAULT_LANGUAGE
  beforeEach(() => {
    pathname = undefined
    choice = undefined
    delete process.env.UI_DEFAULT_LANGUAGE
    delete process.env.UI_LANGUAGES
  })
  afterAll(() => {
    process.env.UI_DEFAULT_LANGUAGE = saved
  })

  it('follows the choice cookie on /welcome, whatever the deployment default', async () => {
    pathname = '/welcome'
    choice = 'zh'
    process.env.UI_DEFAULT_LANGUAGE = 'en'
    expect((await configure()).locale).toBe('zh')
    choice = 'en'
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    expect((await configure()).locale).toBe('en')
  })

  it('falls back to the deployment default on /welcome without a choice', async () => {
    pathname = '/welcome'
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    expect((await configure()).locale).toBe('zh')
    delete process.env.UI_DEFAULT_LANGUAGE
    expect((await configure()).locale).toBe('en')
  })

  describe('with UI_LANGUAGES=en', () => {
    beforeEach(() => {
      process.env.UI_LANGUAGES = 'en'
    })
    afterEach(() => {
      delete process.env.UI_LANGUAGES
    })

    it('serves /welcome in English and with English messages despite a zh choice', async () => {
      pathname = '/welcome'
      choice = 'zh'
      const config = (await configure()) as {
        locale: string
        messages: Record<string, unknown>
      }
      const english = (await import('../../../messages/en.json')).default
      expect(config.locale).toBe('en')
      expect(config.messages).toEqual(english)
    })

    it('rejects a default outside the offered list', async () => {
      pathname = '/welcome'
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      await expect(configure()).rejects.toThrow(/UI_DEFAULT_LANGUAGE/)
    })
  })

  it('follows the zh choice on /welcome with UI_LANGUAGES=en,zh', async () => {
    process.env.UI_LANGUAGES = 'en,zh'
    try {
      pathname = '/welcome'
      choice = 'zh'
      expect((await configure()).locale).toBe('zh')
    } finally {
      delete process.env.UI_LANGUAGES
    }
  })

  it('serves /welcome in Chinese without a cookie when UI_LANGUAGES=en,zh and the default is zh', async () => {
    process.env.UI_LANGUAGES = 'en,zh'
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    try {
      pathname = '/welcome'
      expect((await configure()).locale).toBe('zh')
    } finally {
      delete process.env.UI_LANGUAGES
    }
  })

  it.each([
    '/sign-in',
    '/sign-up/verify-email-address',
    '/sign-in/sso-callback',
  ])(
    'follows the choice on the auth step %s, else the deployment default',
    async (path) => {
      pathname = path
      choice = 'zh'
      process.env.UI_DEFAULT_LANGUAGE = 'en'
      const zh = await configure()
      expect(zh.locale).toBe('zh')
      expect(offer(zh)).toBe('查看中文版')
      choice = undefined
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      const fallbackZh = await configure()
      expect(fallbackZh.locale).toBe('zh')
      expect(offer(fallbackZh)).toBe('查看中文版')
      process.env.UI_DEFAULT_LANGUAGE = 'en'
      const fallbackEn = await configure()
      expect(fallbackEn.locale).toBe('en')
      expect(offer(fallbackEn)).toBe('View this page in English')
    }
  )

  it('treats an invalid deployment default as English and warns', async () => {
    pathname = '/welcome'
    process.env.UI_DEFAULT_LANGUAGE = 'zh-CN'
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await configure()).locale).toBe('en')
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('UI_DEFAULT_LANGUAGE')
    )
    warn.mockRestore()
  })

  it.each(['/app', '/help/install/offline', '/settings', undefined])(
    'keeps %s in English even with choice zh',
    async (path) => {
      pathname = path
      choice = 'zh'
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      expect((await configure()).locale).toBe('en')
    }
  )
})
