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
const configure = () => (requestConfig as unknown as Config)({})

describe('request config outside [locale]', () => {
  const saved = process.env.UI_DEFAULT_LANGUAGE
  beforeEach(() => {
    pathname = undefined
    choice = undefined
    delete process.env.UI_DEFAULT_LANGUAGE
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
      expect(JSON.stringify(zh.messages)).toContain('简体中文')
      choice = undefined
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      expect((await configure()).locale).toBe('zh')
      process.env.UI_DEFAULT_LANGUAGE = 'en'
      expect((await configure()).locale).toBe('en')
    }
  )

  it.each(['/app', '/help/install/offline', undefined])(
    'keeps %s in English even with choice zh',
    async (path) => {
      pathname = path
      choice = 'zh'
      process.env.UI_DEFAULT_LANGUAGE = 'zh'
      expect((await configure()).locale).toBe('en')
    }
  )
})
