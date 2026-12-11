const DSN = 'https://key@o1.ingest.sentry.io/2'

type Sdk = {
  init: jest.Mock
  captureException: jest.Mock
  setUser: jest.Mock
}

// A fresh init module (its state is module-level) against a fresh mocked SDK.
// `factory` runs when the module is first imported, so a throwing factory
// stands for a failed import.
async function load(factory?: () => void) {
  jest.resetModules()
  const sdk: Sdk = {
    init: jest.fn(),
    captureException: jest.fn(),
    setUser: jest.fn(),
  }
  const sdkFactory = jest.fn(() => {
    factory?.()
    return sdk
  })
  jest.doMock('@sentry/nextjs', sdkFactory)
  const mod = await import('../init')
  // Imported after the reset, so it is the instance init.ts uses.
  const { beforeSend, beforeBreadcrumb } = await import('../enxFilter')
  return { ...mod, sdk, sdkFactory, beforeSend, beforeBreadcrumb }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe.each([
  ['unset', undefined],
  ['empty', ''],
  ['whitespace', ' \n\t'],
])('with SENTRY_DSN %s', (_name, dsn) => {
  it('never loads the SDK and reports nothing', async () => {
    const { initSentry, captureIfEnabled, sdk, sdkFactory } = await load()

    initSentry({ SENTRY_DSN: dsn, ENX_VERSION: '1.2.3', EDITION: 'global' })
    await captureIfEnabled(new Error('boom'))
    await flush()

    expect(sdkFactory).not.toHaveBeenCalled()
    expect(sdk.init).not.toHaveBeenCalled()
    expect(sdk.captureException).not.toHaveBeenCalled()
  })

  it('never loads the SDK to set a user', async () => {
    const { initSentry, setUserIfEnabled, sdk, sdkFactory } = await load()

    initSentry({ SENTRY_DSN: dsn })
    await setUserIfEnabled({ id: 'user-a' })
    await setUserIfEnabled(null)
    await flush()

    expect(sdkFactory).not.toHaveBeenCalled()
    expect(sdk.setUser).not.toHaveBeenCalled()
  })
})

describe('with a DSN', () => {
  async function initialised(
    env: Parameters<Awaited<ReturnType<typeof load>>['initSentry']>[0]
  ) {
    const loaded = await load()
    loaded.initSentry(env)
    await flush()
    expect(loaded.sdk.init).toHaveBeenCalledTimes(1)
    return loaded
  }

  it('initialises the SDK with the privacy-first options', async () => {
    const { sdk, beforeSend, beforeBreadcrumb } = await initialised({
      SENTRY_DSN: ` ${DSN} `,
      ENX_VERSION: '1.2.3',
      EDITION: 'cn',
    })

    const options = sdk.init.mock.calls[0][0]
    expect(options).toMatchObject({
      dsn: DSN,
      release: '1.2.3',
      environment: 'cn',
      enableOpenTelemetrySetup: false,
      beforeSend,
      beforeBreadcrumb,
    })
    // jscpd:ignore-start (the test spells the expected object out on purpose, independent of init.ts)
    expect(options.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    })
    // jscpd:ignore-end (the expected dataCollection object ends here)
    expect(options).not.toHaveProperty('tracesSampleRate')
    expect(options).not.toHaveProperty('sendDefaultPii')
    expect(options).not.toHaveProperty('enableLogs')
    expect(options).not.toHaveProperty('replaysSessionSampleRate')
    expect(options).not.toHaveProperty('replaysOnErrorSampleRate')
    expect(options).not.toHaveProperty('profilesSampleRate')
  })

  it('has no replay, tracing or profiling integrations', async () => {
    const { sdk } = await initialised({
      SENTRY_DSN: DSN,
      ENX_VERSION: '',
      EDITION: 'global',
    })

    const { integrations } = sdk.init.mock.calls[0][0]
    const defaults = [
      { name: 'GlobalHandlers' },
      { name: 'BrowserTracing' },
      { name: 'Replay' },
      { name: 'ReplayCanvas' },
      { name: 'BrowserProfiling' },
      { name: 'Breadcrumbs' },
    ]
    expect(integrations(defaults).map((i: { name: string }) => i.name)).toEqual(
      ['GlobalHandlers', 'Breadcrumbs']
    )
    expect(sdk.init.mock.calls[0][0].replayIntegration).toBeUndefined()
  })

  it('sets no release when the version is empty', async () => {
    const { sdk } = await initialised({
      SENTRY_DSN: DSN,
      ENX_VERSION: '',
      EDITION: 'global',
    })

    expect(sdk.init.mock.calls[0][0]).not.toHaveProperty('release')
    expect(sdk.init.mock.calls[0][0].environment).toBe('global')
  })

  it('initialises once however often it is asked', async () => {
    const { initSentry, sdk } = await initialised({
      SENTRY_DSN: DSN,
      ENX_VERSION: '',
      EDITION: 'global',
    })

    initSentry({ SENTRY_DSN: DSN, ENX_VERSION: '', EDITION: 'global' })
    await flush()

    expect(sdk.init).toHaveBeenCalledTimes(1)
  })

  it('captures an error reported while the SDK is still loading, once, after init', async () => {
    const { initSentry, captureIfEnabled, sdk } = await load()
    const error = new Error('boom')

    initSentry({ SENTRY_DSN: DSN, ENX_VERSION: '', EDITION: 'global' })
    const pending = captureIfEnabled(error)
    expect(sdk.captureException).not.toHaveBeenCalled()
    await pending

    expect(sdk.init).toHaveBeenCalledTimes(1)
    expect(sdk.captureException).toHaveBeenCalledTimes(1)
    expect(sdk.captureException).toHaveBeenCalledWith(error)
    expect(sdk.init.mock.invocationCallOrder[0]).toBeLessThan(
      sdk.captureException.mock.invocationCallOrder[0]
    )
  })

  it('drops the error when the SDK import fails', async () => {
    const { initSentry, captureIfEnabled, sdk } = await load(() => {
      throw new Error('chunk failed')
    })

    initSentry({ SENTRY_DSN: DSN, ENX_VERSION: '', EDITION: 'global' })
    await expect(captureIfEnabled(new Error('boom'))).resolves.toBeUndefined()

    expect(sdk.init).not.toHaveBeenCalled()
    expect(sdk.captureException).not.toHaveBeenCalled()
  })
})
