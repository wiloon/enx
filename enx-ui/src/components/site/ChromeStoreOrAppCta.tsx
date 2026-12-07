import type { ReactNode } from 'react'
import Link from 'next/link'
import { SITE } from '@/lib/site'
import ChromeStoreCta from './ChromeStoreCta'

// The Chrome Web Store link, or a link into the app once the extension is
// installed. The landing page's primary calls to action.
export default function ChromeStoreOrAppCta({
  className,
  children,
  goToApp,
}: {
  className: string
  children: ReactNode
  goToApp: ReactNode
}) {
  return (
    <ChromeStoreCta
      className={className}
      installed={
        <Link href={SITE.appPath} className={className}>
          {goToApp} <span aria-hidden="true">→</span>
        </Link>
      }
    >
      {children}
    </ChromeStoreCta>
  )
}
