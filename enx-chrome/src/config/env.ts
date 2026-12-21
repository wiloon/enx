// Environment configuration for ENX Chrome Extension
//
// The URLs themselves live in targets.ts. vite.config.ts resolves the build's
// target (`vite build --mode homelab|production`, plus VITE_* overrides) and
// stamps only that one into the bundle; this module reads the stamped values.
// It must not import TARGETS, or every target ships in every build (#231).

import { decodeAuthConfig, type AuthConfig } from '@/lib/auth/config'
import { readBuildEnv, type BuildEnvKey } from './buildEnv'
import { resolveTargetName, type TargetName } from './targetNames'

export interface EnvConfig {
  apiBaseUrl: string
  frontendBaseUrl: string
  /**
   * Per-provider auth config (ADR-036), stamped from the build target.
   */
  auth: AuthConfig
  // enx-ui origins: the web -> extension channel (ADR-019), the Reader
  // adapter and the data-enx-* stamps.
  uiOrigins: string[]
  // RSSX Reader origins (ADR-033) that get the RSSX site adapter.
  rssxOrigins: string[]
  environment: TargetName
  // Stamped by vite.config.ts for the popup footer; absent under Jest.
  buildCommit?: string
  /** ISO 8601 */
  builtAt?: string
}

// A value vite.config.ts always stamps; missing means a broken build setup.
const stamped = (key: BuildEnvKey): string => {
  const value = readBuildEnv(key)
  if (value === undefined) {
    throw new Error(`[ENX Config] ${key} was not stamped by vite.config.ts`)
  }
  return value
}

const environment = resolveTargetName(stamped('VITE_ENV'))
if (!environment) {
  throw new Error(`[ENX Config] Unknown VITE_ENV value: ${stamped('VITE_ENV')}`)
}

const auth = decodeAuthConfig(readBuildEnv)

// The API server is fixed per build: there is no runtime override (a stale
// `apiBaseUrl` key in chrome.storage.local is simply not read).
export const config: EnvConfig = {
  apiBaseUrl: stamped('VITE_API_BASE_URL'),
  frontendBaseUrl: stamped('VITE_FRONTEND_BASE_URL'),
  auth,
  uiOrigins: stamped('VITE_ENX_UI_ORIGINS').split(',').filter(Boolean),
  rssxOrigins: stamped('VITE_RSSX_ORIGINS').split(',').filter(Boolean),
  environment,
  buildCommit: readBuildEnv('VITE_BUILD_COMMIT'),
  builtAt: readBuildEnv('VITE_BUILD_TIME'),
}

// For debugging
console.log(
  `[ENX Config] Environment: ${config.environment}, API: ${config.apiBaseUrl}`
)
