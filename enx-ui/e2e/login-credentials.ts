// Config-time: whether the run has the Clerk credentials signed-in specs need.
// Its own module so Jest can replace the flag with `jest.mock` without touching
// `process.env`.

type Env = Record<string, string | undefined>

/** True only when both the dev-instance secret key and the test user's email are non-empty. */
export function loginAvailableFrom(env: Env): boolean {
  return Boolean(env.CLERK_SECRET_KEY && env.E2E_CLERK_USER_EMAIL)
}

/**
 * Signed-in specs need a dev-instance secret key and a test user. Without them
 * they are skipped, never faked, and the setup project stays out of the run.
 */
export const loginAvailable = loginAvailableFrom(process.env)
