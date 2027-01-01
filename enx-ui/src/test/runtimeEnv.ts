import { RUNTIME_ENV_GLOBAL, type RuntimeEnv } from '@/lib/runtimeEnv'

// Test-side stand-in for the <script> the root layout injects.
export function setRuntimeEnv(values: Partial<RuntimeEnv>): void {
  ;(window as unknown as Record<string, RuntimeEnv>)[RUNTIME_ENV_GLOBAL] = {
    ENX_EXTENSION_ID: '',
    ENX_EXTENSION_WEB_STORE_URL: '',
    ENX_VERSION: '',
    ENX_GIT_COMMIT: '',
    ENX_BUILD_TIME: '',
    ENX_UI_LANGUAGES: '',
    UI_DEFAULT_LANGUAGE: 'en',
    EDITION: 'global',
    REVIEW_MODE: '',
    SENTRY_DSN: '',
    ENX_THEME_SWITCH_ENABLED: '',
    ENX_READING_POSITIONS_ENABLED: '',
    ENX_PINNED_SENTENCES_ENABLED: '',
    ENX_REVIEW_ENABLED: '',
    ...values,
  }
}
