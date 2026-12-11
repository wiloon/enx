// The Clerk publishable key the e2e servers use, in one place so the config
// (which hands it to the test servers) and the request counter (which decodes
// the frontend API host from it) cannot drift.

// Clerk's dev publishable key (ADR-015) is non-secret.
const DEV_DEFAULT_KEY =
  'pk_test_cmF0aW9uYWwtZGVlci00NDUwLmNsZXJrLmFjY291bnRzLmRldiQ'

export function clerkPublishableKey(): string {
  return process.env.CLERK_PUBLISHABLE_KEY || DEV_DEFAULT_KEY
}

/** The frontend API host a publishable key encodes: `pk_<env>_<base64(host$)>`. */
export function clerkFrontendHost(key: string = clerkPublishableKey()): string {
  const payload = key.replace(/^pk_(test|live)_/, '')
  const host = Buffer.from(payload, 'base64')
    .toString('utf8')
    .replace(/\$$/, '')
  if (!host) throw new Error('Cannot decode a Clerk frontend host from the key')
  return host
}
