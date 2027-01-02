import type { Metadata } from 'next'
import Link from 'next/link'
import { SITE } from '@/lib/site'

export const metadata: Metadata = { title: `Saved links — ${SITE.name}` }

export default function SavedLinksHelpPage() {
  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Save links and find them again
        </h1>
        <p className="text-lg text-muted-foreground">
          Save a web page from the extension popup and return to it later on the
          website.
        </p>
      </header>

      <section aria-labelledby="save" className="space-y-4">
        <h2 id="save" className="text-xl font-semibold">
          Save a link
        </h2>
        <p>
          While signed in to the extension, open the {SITE.name} popup on a web
          page (HTTP or HTTPS) and click <strong>Save</strong> on the{' '}
          <strong>Save this link</strong> card.
        </p>
        <p>Only the link and title are kept, not the article.</p>
      </section>

      <section aria-labelledby="find" className="space-y-4">
        <h2 id="find" className="text-xl font-semibold">
          Find your saved links
        </h2>
        <p>Opening your saved list requires signing in to the website.</p>
        <ul className="list-disc space-y-3 pl-5">
          <li>
            In the extension popup, once the card reads{' '}
            <strong>Link saved</strong>, click{' '}
            <strong>View all saved links</strong>.
          </li>
          <li>
            On the website, choose <strong>Saved Links</strong> in the website’s
            sidebar, or <Link href="/saved">Open Saved Links</Link> directly.
          </li>
        </ul>
      </section>

      <section aria-labelledby="open-and-remove" className="space-y-4">
        <h2 id="open-and-remove" className="text-xl font-semibold">
          Open, rename, or remove a saved link
        </h2>
        <ul className="list-disc space-y-3 pl-5">
          <li>
            Open a saved link by clicking its title, or the address shown when
            it has no title.
          </li>
          <li>
            Rename a saved link with the pencil button in its row, edit the
            title, and press Enter or click <strong>Save</strong> (press Escape
            or click <strong>Cancel</strong> to discard changes).
          </li>
          <li>
            Remove a saved link on the website with the trash button in its row.
            An <strong>Undo</strong> button appears for a few seconds to bring
            it back; removing another link or leaving the page ends that chance.
            You can also open the popup on that page and click the popup card’s{' '}
            <strong>Remove</strong> button (without Undo).
          </li>
        </ul>
      </section>
    </article>
  )
}
