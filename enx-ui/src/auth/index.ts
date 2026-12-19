import { resolveAuthProvider } from '@/lib/authProvider'
import { resolveEdition } from '@/lib/edition'
import { clerkAdapter } from './clerk'
import { logtoAdapter } from './logto'
import { noneAdapter } from './none'
import type { AuthAdapter } from './types'

// Server-side entry (proxy, root layout, sign-in/up routes). Selected per call
// from the runtime AUTH_PROVIDER and EDITION, never at build time. Client code
// reads the neutral context from './context' instead.
export function getAuthAdapter(): AuthAdapter {
  const edition = resolveEdition(process.env.EDITION)
  switch (resolveAuthProvider(process.env.AUTH_PROVIDER, edition)) {
    case 'clerk':
      return clerkAdapter
    case 'logto':
      return logtoAdapter
    case 'none':
      return noneAdapter
  }
}
