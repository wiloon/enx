import { sentryBuildOptions } from '../sentryBuildOptions'

const FORBIDDEN_KEYS = [
  'dsn',
  'tunnelRoute',
  'tracesSampleRate',
  'replaysSessionSampleRate',
  'replaysOnErrorSampleRate',
  'enableLogs',
  '_experiments',
]

const cases: Record<string, Record<string, string | undefined>> = {
  'no env': {},
  'token only': { SENTRY_AUTH_TOKEN: 'sntrys_token' },
  'version only': { ENX_VERSION: 'v1.2.3' },
  'token and version': {
    SENTRY_AUTH_TOKEN: 'sntrys_token',
    ENX_VERSION: 'v1.2.3',
  },
  'empty token and version': { SENTRY_AUTH_TOKEN: '', ENX_VERSION: '' },
}

describe('sentryBuildOptions', () => {
  it.each(Object.entries(cases))('%s: fixed options', (_name, env) => {
    const options = sentryBuildOptions(env)
    expect(options.org).toBe('starlabrys')
    expect(options.project).toBe('enx-ui')
    expect(options.telemetry).toBe(false)
    expect(options.buildTimeInstrumentation).toBe(false)
    expect(options.sourcemaps?.delete).toBe(true)
    for (const key of FORBIDDEN_KEYS) {
      expect(options).not.toHaveProperty(key)
    }
  })

  it.each(['unset', 'empty'])(
    'disables the upload without a token (%s)',
    (kind) => {
      const env = kind === 'empty' ? { SENTRY_AUTH_TOKEN: '' } : {}
      expect(sentryBuildOptions(env).sourcemaps?.upload).toBe(false)
    }
  )

  it('enables the upload with a token', () => {
    expect(
      sentryBuildOptions({ SENTRY_AUTH_TOKEN: 'sntrys_token' }).sourcemaps
        ?.upload
    ).toBe(true)
  })

  it('does not put the token in the options', () => {
    expect(
      JSON.stringify(sentryBuildOptions({ SENTRY_AUTH_TOKEN: 'sntrys_token' }))
    ).not.toContain('sntrys_token')
  })

  it.each([{}, { ENX_VERSION: '' }])(
    'creates no release without a version: %j',
    (env) => {
      expect(sentryBuildOptions(env).release).toEqual({
        create: false,
        finalize: false,
        inject: false,
      })
    }
  )

  it('names the release after ENX_VERSION', () => {
    expect(sentryBuildOptions({ ENX_VERSION: 'v1.2.3' }).release?.name).toBe(
      'v1.2.3'
    )
  })
})
