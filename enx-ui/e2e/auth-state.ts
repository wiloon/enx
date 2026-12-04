// ADR-109: the run-scoped Clerk session snapshot shared by the signed-in
// project. Config-time helpers only: no Playwright test API in here, so
// playwright.config.ts can import it.

import fs from 'node:fs'
import path from 'node:path'

/** Tag that opts a test or describe into the `chromium-signed-in` project. */
export const SIGNED_IN_TAG = '@signed-in'

/** Name of the setup project that signs in once per run. */
export const AUTH_SETUP_PROJECT = 'auth-setup'

/** Dev-instance user to sign in as, e.g. `e2e+clerk_test@example.com`. */
export const E2E_USER_EMAIL = process.env.E2E_CLERK_USER_EMAIL ?? ''

/**
 * Signed-in specs need a dev-instance secret key and a test user. Without them
 * they are skipped, never faked, and the setup project stays out of the run.
 */
export const loginAvailable = Boolean(
  process.env.CLERK_SECRET_KEY && E2E_USER_EMAIL
)

const RUN_ID_VAR = 'E2E_AUTH_RUN_ID'

/**
 * Run-scoped snapshot path under the git-ignored `test-results/auth/`. The
 * first config load (the runner process) picks the run id; workers inherit it
 * through the process environment, so every process agrees on the file.
 * `E2E_AUTH_STATE_FILE` points a run at a disposable path instead.
 */
export function authStatePath(): string {
  if (process.env.E2E_AUTH_STATE_FILE) return process.env.E2E_AUTH_STATE_FILE
  if (!process.env[RUN_ID_VAR]) {
    process.env[RUN_ID_VAR] = `${process.pid}-${Date.now()}`
  }
  return path.join(
    __dirname,
    '..',
    'test-results',
    'auth',
    `enx-ui-${process.env[RUN_ID_VAR]}.json`
  )
}

export type StorageStateSnapshot = {
  cookies: Array<Record<string, unknown>>
  origins: Array<{
    origin: string
    localStorage: Array<{ name: string; value: string }>
  }>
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
