import { sentryBuildConfig, sentryDefine } from '../sentryBuildConfig'

const DSN = 'https://key@o1.ingest.sentry.io/2'
const LOCAL_DSN = 'http://key@localhost:9000/3'
const OFF = { dsn: undefined, enabled: false }

describe('sentryBuildConfig', () => {
  it('stamps the environment DSN into a production build', () => {
    expect(
      sentryBuildConfig({ name: 'production' }, { VITE_SENTRY_DSN: DSN })
    ).toEqual({ dsn: DSN, enabled: true })
  })

  it('is off for a production build without a DSN', () => {
    expect(sentryBuildConfig({ name: 'production' }, {})).toEqual(OFF)
    expect(
      sentryBuildConfig({ name: 'production' }, { VITE_SENTRY_DSN: '' })
    ).toEqual({ dsn: '', enabled: false })
  })

  it.each(['development', 'homelab', 'homelab-test', 'china'])(
    'is off for %s whatever DSN the environment holds',
    name => {
      for (const dsn of [DSN, LOCAL_DSN]) {
        expect(sentryBuildConfig({ name }, { VITE_SENTRY_DSN: dsn })).toEqual(
          OFF
        )
      }
    }
  )

  it('uses the collector DSN for an e2e build', () => {
    expect(
      sentryBuildConfig(
        { name: 'development' },
        { ENX_E2E_BUILD: '1', VITE_SENTRY_DSN: DSN }
      )
    ).toEqual({ dsn: 'http://e2e@localhost:8766/1', enabled: true })
  })
})

describe('sentryDefine', () => {
  it('quotes a DSN and enables', () => {
    expect(sentryDefine({ dsn: DSN, enabled: true })).toEqual({
      'import.meta.env.VITE_SENTRY_DSN': JSON.stringify(DSN),
      __SENTRY_ENABLED__: 'true',
    })
  })

  it('uses the undefined token and disables', () => {
    expect(sentryDefine(OFF)).toEqual({
      'import.meta.env.VITE_SENTRY_DSN': 'undefined',
      __SENTRY_ENABLED__: 'false',
    })
  })
})
