// The service worker cannot import() (it is disallowed on
// ServiceWorkerGlobalScope), so the SDK reaches it through this static import.
// Only background.ts references it, and only when SENTRY_ENABLED: in a build
// without a DSN the flag folds to false, nothing references this module, and
// the SDK is dropped from the bundle (ADR-117 Decision 2).
import * as sdk from '@sentry/browser'

export const loadWorkerSdk = () => Promise.resolve(sdk)
