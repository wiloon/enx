// Error reporting for the extension's own-origin contexts: service worker,
// side panel, popup and options page (ADR-117 Decisions 1-3). One scoped
// BrowserClient per context, as Sentry's guide for shared environments says:
// no Sentry.init, no global handlers or breadcrumb integrations, nothing on
// window.Sentry.
//
// @sentry/browser is imported dynamically inside the SENTRY_ENABLED branch, so
// a build without a DSN folds the flag to false and drops the branch and its
// chunk (scripts/check-bundle-env.mjs rejects a no-DSN bundle holding the SDK).

import { readBuildEnv } from '@/config/buildEnv'
import { config } from '@/config/env'
import { APP_VERSION, SENTRY_ENABLED, loadSentrySdk } from '@/config/sentryBuild'
import { TAG_PREFIX } from '@/config/version'
import type { BrowserOptions } from '@sentry/browser'
import { createRoot, type Root } from 'react-dom/client'
import {
  BUILD_ASSET_PATTERN,
  createChromeEventFilter,
} from './sentry/chromeEventFilter'

export type SentrySdk = typeof import('@sentry/browser')

export type ReportContext =
  | 'worker'
  | 'sidepanel'
  | 'popup'
  | 'options'
  | 'content'

/** How a client's envelopes leave; the default posts with fetch. */
export type TransportFactory = (
  sentry: SentrySdk
) => NonNullable<BrowserOptions['transport']>

/** Where an error was caught; becomes the event's `mechanism.type`. */
export type ReportMechanism =
  | 'auto.browser.onerror'
  | 'auto.browser.unhandledrejection'
  | 'auto.worker.onmessage'
  | 'auto.react.on_uncaught_error'
  | 'auto.react.on_caught_error'

export interface ErrorReporter {
  report(error: unknown, mechanism: ReportMechanism): void
}

// Resolves fetch when sending, from the extension's own origin.
const fetchTransport: TransportFactory = sentry => options =>
  sentry.makeFetchTransport(options, (input, init) =>
    globalThis.fetch(input, init)
  )

const USER_LOOKUP_TIMEOUT_MS = 2000
export const NO_REPORTER: ErrorReporter = { report() {} }
/** The account-session owner the worker writes (background.ts). */
export const ACCOUNT_SESSION_OWNER_KEY = 'enx-account-session-owner'

/**
 * A reporter for one context. `userId` is read at capture time: a string
 * becomes `user: { id }`, null leaves the event without a user.
 */
export function createErrorReporter(
  context: ReportContext,
  userId: () => Promise<string | null> | string | null,
  loadSdk?: () => Promise<SentrySdk>,
  makeTransport: TransportFactory = fetchTransport
): ErrorReporter {
  // A service worker cannot import() (HTML spec), so the worker passes a
  // loader over a static import; pages take the lazy chunk.
  const load = loadSdk ?? loadSentrySdk
  const dsn = readBuildEnv('VITE_SENTRY_DSN')
  if (!SENTRY_ENABLED || !load || !dsn) return NO_REPORTER

  const buildScope = () => load().then(sentry => {
    const { sanitizeEvent, beforeBreadcrumb } = createChromeEventFilter({
      extensionId: chrome.runtime.id,
      assetPattern: BUILD_ASSET_PATTERN,
    })
    const client = new sentry.BrowserClient({
      dsn,
      release: `${TAG_PREFIX}${APP_VERSION}`,
      environment: config.environment,
      stackParser: sentry.defaultStackParser,
      transport: makeTransport(sentry),
      integrations: [],
      // Default true makes the SDK send infer_ip "auto", so Relay stores the
      // connection IP (ADR-117 decision 3: no IP).
      dataCollection: { userInfo: false },
      beforeSend: sanitizeEvent,
      beforeBreadcrumb,
    })
    const scope = new sentry.Scope()
    scope.setClient(client)
    scope.setTag('context', context)
    client.init()
    return scope
  })
  // Built on the first report: a content script runs on every page, and most
  // pages never raise an error of the extension's.
  let scopePromise: ReturnType<typeof buildScope> | undefined
  const scope = () => (scopePromise ??= buildScope())

  return {
    report(error, mechanism) {
      void (async () => {
        try {
          const ready = await scope()
          // A slow user lookup (the worker asks Clerk) must not hold the
          // report back: after the wait the event goes out without a user.
          let timer: ReturnType<typeof setTimeout> | undefined
          const id = await Promise.race([
            Promise.resolve(userId()),
            new Promise<null>(resolve => {
              timer = setTimeout(() => resolve(null), USER_LOOKUP_TIMEOUT_MS)
            }),
          ]).finally(() => clearTimeout(timer))
          ready.setUser(id === null ? null : { id })
          ready.captureException(error, {
            mechanism: { type: mechanism, handled: false },
          })
        } catch {
          // Reporting must never raise an error of its own.
        }
      })()
    },
  }
}

/**
 * A reporter for an extension page. The user is the account-session owner in
 * chrome.storage.session: read at start, refreshed on every change, so a
 * sign-out or account switch applies while the page stays open.
 */
export function createPageReporter(
  context: Exclude<ReportContext, 'worker' | 'content'>
): ErrorReporter {
  if (!SENTRY_ENABLED) return NO_REPORTER
  let owner: string | null = null
  const initial = Promise.resolve(
    chrome.storage.session.get(ACCOUNT_SESSION_OWNER_KEY)
  )
    .then(stored => {
      const value = stored?.[ACCOUNT_SESSION_OWNER_KEY]
      owner = typeof value === 'string' ? value : null
    })
    .catch(() => {})
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[ACCOUNT_SESSION_OWNER_KEY]
    if (area !== 'session' || !change) return
    owner = typeof change.newValue === 'string' ? change.newValue : null
  })
  return createErrorReporter(context, async () => {
    await initial
    return owner
  })
}

/**
 * The page's React root, with uncaught and caught render errors and the
 * window's `error` / `unhandledrejection` events reported to the page's scope.
 * Without reporting it is a plain createRoot. Adds no error boundary.
 */
export function createReportingRoot(
  container: Element,
  context: Exclude<ReportContext, 'worker' | 'content'>
): Root {
  const reporter = createPageReporter(context)
  if (reporter === NO_REPORTER) return createRoot(container)

  window.addEventListener('error', event => {
    reporter.report(event.error, 'auto.browser.onerror')
  })
  window.addEventListener('unhandledrejection', event => {
    reporter.report(event.reason, 'auto.browser.unhandledrejection')
  })
  return createRoot(container, {
    onUncaughtError(error) {
      console.error(error)
      reporter.report(error, 'auto.react.on_uncaught_error')
    },
    onCaughtError(error) {
      console.error(error)
      reporter.report(error, 'auto.react.on_caught_error')
    },
  })
}
