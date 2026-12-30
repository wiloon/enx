import type { Metadata } from 'next'
import Link from 'next/link'
import { currentEdition } from '@/lib/runtimeEnv'
import { SITE } from '@/lib/site'

export const metadata: Metadata = {
  title: `Install from the Chrome Web Store — ${SITE.name}`,
}

export default function InstallPage() {
  if (currentEdition() === 'cn') return <p>Browser extension coming soon.</p>
  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Install from the Chrome Web Store
        </h1>
        <p className="text-lg text-muted-foreground">
          Add {SITE.name} to desktop Chrome, then finish setup on the Welcome
          page.
        </p>
      </header>
      <section aria-labelledby="add" className="space-y-4">
        <h2 id="add" className="text-xl font-semibold">
          1. Open the official listing
        </h2>
        <p>
          <a
            href={SITE.chromeWebStoreUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open the {SITE.name} listing
          </a>{' '}
          in desktop Chrome and click <strong>Add to Chrome</strong>.
        </p>
        <p>
          Can’t access the store?{' '}
          <Link href="/help/install/offline">
            Install manually from a ZIP file
          </Link>
          .
        </p>
      </section>
      <section aria-labelledby="confirm" className="space-y-4">
        <h2 id="confirm" className="text-xl font-semibold">
          2. Confirm the installation
        </h2>
        <p>
          In the permissions dialog, review the requested permissions and click{' '}
          <strong>Add extension</strong> to confirm.
        </p>
      </section>
      <section aria-labelledby="finish" className="space-y-4">
        <h2 id="finish" className="text-xl font-semibold">
          3. Continue on the Welcome page
        </h2>
        <p>
          After installation, {SITE.name} opens the Welcome page or switches
          back to it if it is already open. Sign in, pin the icon and try the
          sample article there.
        </p>
        <p>
          {/* /welcome follows the UI language choice: a plain anchor loads
              its own document. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/welcome">Continue setup</a> ·{' '}
          <Link href="/help/get-started">Read the getting-started guide</Link>
        </p>
      </section>
    </article>
  )
}
