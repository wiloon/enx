import { withServerEnv } from '@/test/serverEnv'
import { serverPopupStatsEnabled, serverRuntimeEnv } from '../runtimeEnv'

describe('UI_DEFAULT_LANGUAGE in the injected env', () => {
  const original = process.env.UI_DEFAULT_LANGUAGE
  afterEach(() => {
    if (original === undefined) delete process.env.UI_DEFAULT_LANGUAGE
    else process.env.UI_DEFAULT_LANGUAGE = original
  })

  it('injects zh when configured', () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh'
    expect(serverRuntimeEnv().UI_DEFAULT_LANGUAGE).toBe('zh')
  })

  it('injects en when unset', () => {
    delete process.env.UI_DEFAULT_LANGUAGE
    expect(serverRuntimeEnv().UI_DEFAULT_LANGUAGE).toBe('en')
  })

  it('injects en for an invalid value and warns once on the server', () => {
    process.env.UI_DEFAULT_LANGUAGE = 'zh-TW'
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(serverRuntimeEnv().UI_DEFAULT_LANGUAGE).toBe('en')
    expect(serverRuntimeEnv().UI_DEFAULT_LANGUAGE).toBe('en')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('UI_DEFAULT_LANGUAGE')
    )
    warn.mockRestore()
  })
})

it('provides the published extension ID and install link without deployment overrides', () => {
  const originalId = process.env.ENX_EXTENSION_ID
  const originalUrl = process.env.ENX_EXTENSION_WEB_STORE_URL
  delete process.env.ENX_EXTENSION_ID
  delete process.env.ENX_EXTENSION_WEB_STORE_URL
  try {
    expect(serverRuntimeEnv()).toMatchObject({
      ENX_EXTENSION_ID: 'combdcldlodkikjfhjbdbogjlfmnbjkf',
      ENX_EXTENSION_WEB_STORE_URL:
        'https://chromewebstore.google.com/detail/catglish-learn-english-as/combdcldlodkikjfhjbdbogjlfmnbjkf',
    })
  } finally {
    if (originalId === undefined) delete process.env.ENX_EXTENSION_ID
    else process.env.ENX_EXTENSION_ID = originalId
    if (originalUrl === undefined)
      delete process.env.ENX_EXTENSION_WEB_STORE_URL
    else process.env.ENX_EXTENSION_WEB_STORE_URL = originalUrl
  }
})

describe('SENTRY_DSN in the injected env', () => {
  const original = process.env.SENTRY_DSN
  afterEach(() => {
    if (original === undefined) delete process.env.SENTRY_DSN
    else process.env.SENTRY_DSN = original
  })

  it('is read at runtime and trimmed', () => {
    process.env.SENTRY_DSN = '  https://key@o1.ingest.sentry.io/2 \n'
    expect(serverRuntimeEnv().SENTRY_DSN).toBe(
      'https://key@o1.ingest.sentry.io/2'
    )
  })

  it('is empty when unset', () => {
    delete process.env.SENTRY_DSN
    expect(serverRuntimeEnv().SENTRY_DSN).toBe('')
  })
})

it('uses the published install link when deployment configuration is empty', () => {
  const originalUrl = process.env.ENX_EXTENSION_WEB_STORE_URL
  process.env.ENX_EXTENSION_WEB_STORE_URL = ''
  try {
    expect(serverRuntimeEnv().ENX_EXTENSION_WEB_STORE_URL).toBe(
      'https://chromewebstore.google.com/detail/catglish-learn-english-as/combdcldlodkikjfhjbdbogjlfmnbjkf'
    )
  } finally {
    if (originalUrl === undefined)
      delete process.env.ENX_EXTENSION_WEB_STORE_URL
    else process.env.ENX_EXTENSION_WEB_STORE_URL = originalUrl
  }
})

describe('website theme switching at runtime', () => {
  const original = process.env.ENX_THEME_SWITCH_ENABLED

  afterEach(() => {
    if (original === undefined) delete process.env.ENX_THEME_SWITCH_ENABLED
    else process.env.ENX_THEME_SWITCH_ENABLED = original
  })

  it('enables switching only when the flag is explicitly true', () => {
    delete process.env.ENX_THEME_SWITCH_ENABLED
    expect(serverRuntimeEnv()).toHaveProperty('ENX_THEME_SWITCH_ENABLED', '')
    process.env.ENX_THEME_SWITCH_ENABLED = 'yes'
    expect(serverRuntimeEnv()).toHaveProperty('ENX_THEME_SWITCH_ENABLED', '')
    process.env.ENX_THEME_SWITCH_ENABLED = 'true'
    expect(serverRuntimeEnv()).toHaveProperty(
      'ENX_THEME_SWITCH_ENABLED',
      'true'
    )
  })
})

describe('China runtime configuration', () => {
  withServerEnv({ EDITION: 'cn', AUTH_PROVIDER: 'none' })
  it('injects review mode only for the public review deployment', () => {
    expect(serverRuntimeEnv().REVIEW_MODE).toBe('true')
    process.env.AUTH_PROVIDER = 'logto'
    expect(serverRuntimeEnv().REVIEW_MODE).toBe('')
    expect(serverRuntimeEnv().ENX_EXTENSION_WEB_STORE_URL).toBe('')
    delete process.env.EDITION
    delete process.env.AUTH_PROVIDER
    expect(serverRuntimeEnv().REVIEW_MODE).toBe('')
  })
})

describe('popup statistics at runtime', () => {
  withServerEnv({})

  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['yes', false],
    ['TRUE', false],
    [' true ', false],
    ['true', true],
  ])(
    'enables popup statistics for %j only on explicit opt-in',
    (setting, enabled) => {
      if (setting === undefined) delete process.env.ENX_POPUP_STATS_ENABLED
      else process.env.ENX_POPUP_STATS_ENABLED = setting

      expect(serverPopupStatsEnabled()).toBe(enabled)
    }
  )
})
