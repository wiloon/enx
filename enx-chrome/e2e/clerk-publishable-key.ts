// The frontend API host of the Clerk publishable key the e2e run uses, for the
// request counter. Same export as enx-ui/e2e/clerk-publishable-key.ts, which
// is not a copy: the two sub-projects keep their default key in different places.

import { DEV_CLERK_PUBLISHABLE_KEY } from '../src/config/targets'

/** The frontend API host a publishable key encodes: `pk_<env>_<base64(host$)>`. */
export function clerkFrontendHost(
  key: string = process.env.CLERK_PUBLISHABLE_KEY || DEV_CLERK_PUBLISHABLE_KEY
): string {
  // jscpd:ignore-start (decoding the key is the same in enx-ui; the two share no import)
  const payload = key.replace(/^pk_(test|live)_/, '')
  const host = Buffer.from(payload, 'base64')
    .toString('utf8')
    .replace(/\$$/, '')
  if (!host) throw new Error('Cannot decode a Clerk frontend host from the key')
  return host
  // jscpd:ignore-end (end of the key decoding)
}
