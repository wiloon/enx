// ADR-109: the run-scoped Clerk session snapshot the local extension suite
// reuses. Config-time helpers only (no Playwright test API), so
// playwright.config.ts can import it. enx-ui keeps its own copy of the same
// idea in enx-ui/e2e/auth-state.ts; the two sub-projects share no import.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * ADR-109: the local extension suite reuses one saved session by default.
 * `E2E_SHARED_SESSION=0` returns to a sign-in per test.
 */
export function sharedSessionRequested(): boolean {
  return process.env.E2E_SHARED_SESSION !== '0'
}

/** Name of the setup project that signs in once per run. */
export const AUTH_SETUP_PROJECT = 'auth-setup'

/**
 * Specs that change the shared user's Clerk session (sign out, switch account)
 * and so sign in on their own, per test, in `chromium-isolated`
 * project. Everything else that uses `signedIn` reuses the shared snapshot.
 * The fresh-user specs (new-user-welcome, invite-link, ai-word-and-credits)
 * never use `signedIn`: they create and sign in their own users.
 */
export const ISOLATED_SESSION_SPECS = [
  'account-switch.spec.ts',
  'popup-login.spec.ts',
]

/**
 * Tag of the cases in ISOLATED_SESSION_SPECS that actually sign out. Only they
 * need `auth-setup`; the rest of popup-login.spec.ts stays in `chromium`, so a
 * setup failure does not skip its signed-out tests.
 */
export const ISOLATED_TAG = '@isolated'

/**
 * Spec files that reuse the shared snapshot: they depend on the `signedIn`
 * fixture (or restore the snapshot themselves) and are not isolated.
 */
export function sharedSessionSpecs(): string[] {
  return fs
    .readdirSync(here)
    .filter(name => name.endsWith('.spec.ts'))
    .filter(name => !name.startsWith('homelab-'))
    .filter(name => !ISOLATED_SESSION_SPECS.includes(name))
    .filter(name =>
      /\bsignedIn\b|\brestoreSharedSession\b/.test(
        fs.readFileSync(path.join(here, name), 'utf8')
      )
    )
}

const RUN_ID_VAR = 'E2E_AUTH_RUN_ID'

/**
 * Picks the run id if none is set. playwright.config.ts calls it at load, in
 * the runner process before any worker forks, so workers inherit it.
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
    here,
    '..',
    'test-results',
    'auth',
    `enx-chrome-${process.env[RUN_ID_VAR]}.json`
  )
}

export type SnapshotCookie = {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite: 'Strict' | 'Lax' | 'None'
}

export type StorageStateSnapshot = {
  cookies: SnapshotCookie[]
  origins: {
    origin: string
    localStorage: { name: string; value: string }[]
  }[]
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

export type SignInStep = 'ready' | 'reload' | 'fallback' | 'fail'

/**
 * ADR-109 recovery order for a test's session: use it when usable; else try a
 * newer snapshot from disk (once); else sign in again, at most once per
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
