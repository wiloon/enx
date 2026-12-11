import { sentryBuildOptions } from '../sentryBuildOptions'

const mockWithNextIntl = jest.fn((config: object) => ({
  wrappedByIntl: config,
}))
const mockWithSentryConfig = jest.fn((config: object) => ({
  wrappedBySentry: config,
}))

jest.mock('next-intl/plugin', () => ({
  __esModule: true,
  default: jest.fn(() => mockWithNextIntl),
}))
jest.mock('@sentry/nextjs/config', () => ({
  withSentryConfig: mockWithSentryConfig,
}))

describe('next.config.ts', () => {
  it('wraps the intl-wrapped config in withSentryConfig as the outermost wrapper', async () => {
    const mod = await import('../../../next.config')

    expect(mockWithNextIntl).toHaveBeenCalledTimes(1)
    expect(mockWithSentryConfig).toHaveBeenCalledTimes(1)
    const [config, options] = mockWithSentryConfig.mock.calls[0] as unknown as [
      object,
      object,
    ]
    expect(config).toBe(mockWithNextIntl.mock.results[0].value)
    expect(options).toEqual(sentryBuildOptions(process.env))
    expect(mod.default).toBe(mockWithSentryConfig.mock.results[0].value)
  })

  it('keeps the build-only Sentry trees out of the standalone trace', () => {
    const [intlArg] = mockWithNextIntl.mock.calls[0] as unknown as [
      { outputFileTracingExcludes: Record<string, string[]> },
    ]
    expect(intlArg.outputFileTracingExcludes['*']).toEqual(
      expect.arrayContaining([
        '**/node_modules/@sentry/cli/**',
        '**/node_modules/@sentry/bundler-plugins/**',
      ])
    )
  })
})
