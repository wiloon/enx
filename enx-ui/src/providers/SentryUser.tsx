'use client'

import { useEffect } from 'react'
import { useMe } from '@/hooks/useMe'
import { setUserIfEnabled } from '@/lib/sentry/init'

// Attaches the enx user ID to Sentry events (ADR-117 Decision 3), and clears
// it while signed out or while the next account's /api/me is pending. No
// unmount cleanup: global-error replaces the root layout and reports after the
// providers are gone, and that report keeps the last user.
export default function SentryUser() {
  const { me } = useMe()
  const id = me?.id

  useEffect(() => {
    void setUserIfEnabled(id ? { id } : null)
  }, [id])

  return null
}
