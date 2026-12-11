'use client'

import NextError from 'next/error'
import { useEffect } from 'react'
import { captureIfEnabled } from '@/lib/sentry/init'

// Replaces the root layout when it throws, so it renders its own <html>.
export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string }
}) {
  useEffect(() => {
    void captureIfEnabled(error)
  }, [error])

  return (
    <html lang="en">
      <body>
        {/* statusCode 0 renders Next's generic client-side error page. */}
        <NextError statusCode={0} />
      </body>
    </html>
  )
}
