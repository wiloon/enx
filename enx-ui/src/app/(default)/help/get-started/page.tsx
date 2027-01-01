import type { Metadata } from 'next'
import Link from 'next/link'
import HelpScreenshot from '@/components/help/HelpScreenshot'
import { SITE } from '@/lib/site'

export const metadata: Metadata = { title: `Get started — ${SITE.name}` }

export default function GetStartedPage() {
  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Get started with {SITE.name}
        </h1>
        <p className="text-lg text-muted-foreground">
          Pin the icon and try your first word lookup.
        </p>
        <p>
          Need the extension first?{' '}
          <Link href="/help/install">Install from the Chrome Web Store</Link> or{' '}
          <Link href="/help/install/offline">
            install manually from a ZIP file
          </Link>
          .
        </p>
      </header>
      <section aria-labelledby="pin" className="space-y-4">
        <h2 id="pin" className="text-xl font-semibold">
          1. Pin the icon to Chrome’s toolbar
        </h2>
        <p>
          Click the puzzle-piece icon to the right of Chrome’s address bar, then
          click the pin next to {SITE.name}. The {SITE.name} icon will stay on
          the toolbar, ready whenever you want to read.
        </p>
        <HelpScreenshot
          file="get-started/pin-extension.png"
          caption={`Chrome’s extensions menu with the pin next to ${SITE.name} highlighted.`}
        />
      </section>
      <section aria-labelledby="sign-in" className="space-y-4">
        <h2 id="sign-in" className="text-xl font-semibold">
          2. Sign in or try reading without an account
        </h2>
        <p>
          Click the {SITE.name} icon in Chrome’s toolbar and choose{' '}
          <strong>Sign in</strong>. If it opens the website, finish signing in
          or create an account there, then reopen the popup.
        </p>
        <p>
          If this browser has never signed in, you can choose{' '}
          <strong>Read with {SITE.name}</strong> and look up words in the
          dictionary up to a daily limit. If you’re signed out after using an
          account on this browser, sign in again to continue reading.
        </p>
        <p>
          In version 0.7.0, choose <strong>Sign in on the website</strong> and
          finish signing in before turning on reading.
        </p>
      </section>
      <section aria-labelledby="enable" className="space-y-4">
        <h2 id="enable" className="text-xl font-semibold">
          3. Turn on {SITE.name} for the sample article
        </h2>
        <p>
          {/* /welcome follows the UI language choice in its own document. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/welcome">Open Welcome</a> and find the sample article, or{' '}
          <Link href="/reader/sample">open the sample article</Link> directly.
          On the sample tab, click the {SITE.name} toolbar icon and choose{' '}
          <strong>Read with {SITE.name}</strong> if reading is off.
        </p>
        <HelpScreenshot
          file="get-started/enable-reading.png"
          caption={`The ${SITE.name} popup with Read with ${SITE.name} highlighted.`}
        />
      </section>
      <section aria-labelledby="lookup" className="space-y-4">
        <h2 id="lookup" className="text-xl font-semibold">
          4. Look up your first word
        </h2>
        <p>
          Click a word you don’t know in the sample article to see its
          dictionary definition. When you’re signed in, words you look up join
          your Word List so you can return to them later.
        </p>
        <HelpScreenshot
          file="get-started/word-lookup.png"
          caption="The word popover beside the selected word in the sample article (version 0.7.0)."
        />
        <p>
          Without an account, your lookups aren’t saved. The Word List,{' '}
          <strong>Know It</strong>, lookup highlighting, and sentence and phrase
          translation all need an account.
        </p>
        <p>
          Once signed in, choose <strong>Translate sentence</strong> in the word
          popover to send the whole sentence to the side panel. In version
          0.7.0, look for the <strong>Sentence translation</strong> icon.
        </p>
        <p>
          On another supported English article, click the toolbar icon and
          choose <strong>Read with {SITE.name}</strong> again to start reading
          with it on that page.
        </p>
        <p>
          <Link href="/help/word-lookup">Look up words while reading</Link> to
          learn how to translate a sentence or selection and manage word
          underlines.
        </p>
      </section>
    </article>
  )
}
