// The only module that reads the Vite `define` globals for error reporting.
// Rollup folds SENTRY_ENABLED to the literal sentryDefine writes
// (sentryBuildConfig.ts), so a build without a DSN drops every branch behind it
// together with the @sentry/browser chunk (ADR-117 Decision 2). Jest defines
// neither global, so jest.config.js maps this file to src/test/sentryBuildStub.ts.
export const SENTRY_ENABLED: boolean = __SENTRY_ENABLED__
export const APP_VERSION: string = __APP_VERSION__
