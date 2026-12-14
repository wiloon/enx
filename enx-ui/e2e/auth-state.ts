// ADR-120: the run-scoped Clerk session snapshot shared by the signed-in
// project. Config-time helpers only: no Playwright test API in here, so
// playwright.config.ts can import it.

import fs from 'node:fs'
import path from 'node:path'
import type { BrowserContext } from '@playwright/test'
import * as credentials from './login-credentials'

/** Tag that opts a test or describe into the `chromium-signed-in` project. */
export const SIGNED_IN_TAG = '@signed-in'

/**
 * Tag for every test that checks a width below 768px. Mobile width is paused
 * (#1913), so those tests run only with `E2E_MOBILE=1`.
 */
export const MOBILE_TAG = '@mobile'

/** Name of the setup project that signs in once per run. */
export const AUTH_SETUP_PROJECT = 'auth-setup'

/** Dev-instance user to sign in as, e.g. `e2e+clerk_test@example.com`. */
export const E2E_USER_EMAIL = process.env.E2E_CLERK_USER_EMAIL ?? ''

/** The flag lives in its own module; specs and the config import it here. */
export { loginAvailable, loginAvailableFrom } from './login-credentials'

/** Why signed-in describes skip without Clerk credentials. */
export const LOGIN_SKIP_REASON =
  'needs CLERK_SECRET_KEY (Clerk dev instance) and E2E_CLERK_USER_EMAIL -- see ADR-121'

const RUN_ID_VAR = 'E2E_AUTH_RUN_ID'

/**
 * Picks the run id if none is set. playwright.config.ts calls it at load, in
 * the runner process before any worker forks, so workers inherit the id
 * through the environment and every process agrees on the snapshot file.
 */
export function initAuthRunId(): void {
  if (!process.env[RUN_ID_VAR]) {
    process.env[RUN_ID_VAR] = `${process.pid}-${Date.now()}`
  }
}

/**
 * Run-scoped snapshot path under the git-ignored `test-results/auth/`.
 * `E2E_AUTH_STATE_FILE` points a run at a disposable path instead.
 */
export function authStatePath(): string {
  if (process.env.E2E_AUTH_STATE_FILE) return process.env.E2E_AUTH_STATE_FILE
  initAuthRunId()
  return path.join(
    __dirname,
    '..',
    'test-results',
    'auth',
    `enx-ui-${process.env[RUN_ID_VAR]}.json`
  )
}

export type StorageStateSnapshot = Awaited<
  ReturnType<BrowserContext['storageState']>
>

/**
 * Every signed-in describe calls `skipWithoutLogin(test)`. Reads the flag at
 * call time, so Jest can swap it through the credentials module.
 */
export function skipWithoutLogin(t: {
  skip(condition: boolean, description: string): void
}): void {
  t.skip(!credentials.loginAvailable, LOGIN_SKIP_REASON)
}

/** The snapshot's raw text, or null when the file is missing or unreadable. */
export function readStateText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * Parses a snapshot. Null for empty or malformed text, or a snapshot with no
 * cookies and no localStorage (nothing to sign in with).
 */
export function parseState(text: string | null): StorageStateSnapshot | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as Partial<StorageStateSnapshot> | null
    if (
      !value ||
      !Array.isArray(value.cookies) ||
      !Array.isArray(value.origins)
    ) {
      return null
    }
    if (value.cookies.length === 0 && value.origins.length === 0) return null
    return value as StorageStateSnapshot
  } catch {
    return null
  }
}

export type SignInStep = 'ready' | 'reload' | 'fallback' | 'fail'

/**
 * ADR-120 recovery order for a test's session: use it when usable; else load
 * a newer snapshot from disk (once); else sign in again, at most once per
 * worker; else fail.
 */
export function nextSignInStep(s: {
  usable: boolean
  latestIsNewer: boolean
  reloadedLatest: boolean
  fallbackSignIns: number
}): SignInStep {
  if (s.usable) return 'ready'
  if (s.latestIsNewer && !s.reloadedLatest) return 'reload'
  return s.fallbackSignIns >= 1 ? 'fail' : 'fallback'
}

/** Writes via a unique temporary file beside the target, then renames it. */
export function writeStateAtomically(
  file: string,
  state: StorageStateSnapshot
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const unique = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`
  const tmp = `${file}.${unique}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state))
  fs.renameSync(tmp, file)
}
