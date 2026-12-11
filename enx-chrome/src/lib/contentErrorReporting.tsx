// Error reporting for the content script (ADR-117 Decisions 1-3). It runs
// inside other sites' pages, so it reports only the extension's own errors,
// never fetches (the worker posts its envelopes: background/sentryForwarder.ts)
// and leaves the host page's own Sentry alone: the same scoped client as the
// extension's pages, no Sentry.init, nothing on window.Sentry.

import { Component, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  NO_REPORTER,
  createErrorReporter,
  type ErrorReporter,
  type TransportFactory,
} from './errorReporting'

/** The message the content script sends the worker for each envelope. */
export const SENTRY_ENVELOPE_MESSAGE = 'SENTRY_ENVELOPE'

// The envelope the SDK already filtered goes to the worker; nothing is fetched
// from the page's origin.
const workerTransport: TransportFactory = () => () => ({
  send: async envelope => {
    try {
      void Promise.resolve(
        chrome.runtime.sendMessage({ type: SENTRY_ENVELOPE_MESSAGE, envelope })
      ).catch(() => {})
    } catch {
      // The extension was updated under this script: nothing to deliver to.
    }
    return {}
  },
  flush: async () => true,
})

/** A stack with a frame inside this extension, as the guide's rule says. */
function hasOwnFrame(error: unknown, extensionId: string): boolean {
  const stack = (error as { stack?: unknown } | null)?.stack
  return (
    typeof stack === 'string' &&
    new RegExp(`^\\s*at .*chrome-extension://${extensionId}/`, 'm').test(stack)
  )
}

/** Renders nothing once a child fails, so a broken overlay leaves the page intact. */
class ContentErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function createContentRoot(container: Element, reporter: ErrorReporter): Root {
  const root = createRoot(container, {
    onUncaughtError(error) {
      console.error(error)
      reporter.report(error, 'auto.react.on_uncaught_error')
    },
    onCaughtError(error) {
      console.error(error)
      reporter.report(error, 'auto.react.on_caught_error')
    },
  })
  return {
    render: element =>
      root.render(<ContentErrorBoundary>{element}</ContentErrorBoundary>),
    unmount: () => root.unmount(),
  }
}

/**
 * Starts the content script's reporting: window listeners for the
 * extension's own errors, and the factory for every React root it mounts.
 * Call it before anything else the script puts in the page.
 */
export function startContentErrorReporting(): {
  createRoot: (container: Element) => Root
} {
  const reporter = createErrorReporter(
    'content',
    () => null,
    undefined,
    workerTransport
  )
  if (reporter !== NO_REPORTER) {
    const extensionId = chrome.runtime.id
    window.addEventListener('error', event => {
      if (hasOwnFrame(event.error, extensionId)) {
        reporter.report(event.error, 'auto.browser.onerror')
      }
    })
    window.addEventListener('unhandledrejection', event => {
      if (hasOwnFrame(event.reason, extensionId)) {
        reporter.report(event.reason, 'auto.browser.unhandledrejection')
      }
    })
  }
  return { createRoot: container => createContentRoot(container, reporter) }
}
