import type { Metadata } from 'next'
import Link from 'next/link'
import HelpScreenshot from '@/components/help/HelpScreenshot'
import { SITE } from '@/lib/site'

export const metadata: Metadata = { title: `Word lookup — ${SITE.name}` }

export default function WordLookupHelpPage() {
  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Look up words while reading
        </h1>
        <p className="text-lg text-muted-foreground">
          Find the meaning of an unfamiliar word without leaving your article.
        </p>
      </header>
      <section aria-labelledby="start" className="space-y-4">
        <h2 id="start" className="text-xl font-semibold">
          Turn on reading
        </h2>
        <p>
          Open a supported English article in Chrome. Click the {SITE.name}{' '}
          toolbar icon and choose <strong>Read with {SITE.name}</strong>. The
          default keyboard shortcut is Alt+C (Option+C on Mac). You can change
          it in Chrome’s extension keyboard shortcuts.
        </p>
        <p>
          To practice, try the sample article on{' '}
          {/* /welcome follows the UI language choice in its own document. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/welcome">Welcome</a>. For help pinning the extension or
          signing in, see{' '}
          <Link href="/help/get-started">Get started with {SITE.name}</Link>.
        </p>
      </section>
      <section aria-labelledby="lookup" className="space-y-4">
        <h2 id="lookup" className="text-xl font-semibold">
          Open and close the word popover
        </h2>
        <p>
          Click an English word once in the supported article text to open its
          word popover with a dictionary definition. Click another word to
          replace the open popover with the new lookup.
        </p>
        <p>
          To return to reading, click the <strong>Close</strong> (×) button,
          press Escape or click blank page space outside the popover.
        </p>
        <HelpScreenshot
          file="get-started/word-lookup.png"
          caption="A word’s meaning shown beside the selected word in the sample article."
        />
      </section>
      <section aria-labelledby="controls" className="space-y-4">
        <h2 id="controls" className="text-xl font-semibold">
          Use the word popover
        </h2>
        <ul className="list-disc space-y-3 pl-5">
          <li>
            Read the definition and, when available, the phonetic spelling. Use{' '}
            <strong>Play pronunciation</strong> (speaker icon) to hear the word
            when that control is shown.
          </li>
          <li>
            Select <strong>Open in Cambridge Dictionary</strong> (book icon) to
            read the external dictionary entry in a new tab.
          </li>
          <li>
            <strong>Know It</strong> appears for an eligible dictionary word
            that is not already marked known. Select it to mark the word as
            known.
          </li>
        </ul>
      </section>
      <section aria-labelledby="translate" className="space-y-4">
        <h2 id="translate" className="text-xl font-semibold">
          Translate a sentence or selection
        </h2>
        <p>
          In the word popover, click <strong>Sentence translation</strong> to
          send the whole sentence to the side panel. Catglish briefly highlights
          the sentence in the article.
        </p>
        <p>
          Select a complete sentence in the article, then click{' '}
          <strong>Translate selection</strong> beside it to confirm. The result
          appears in the side panel. For a short phrase within a sentence, the
          same button can show the phrase’s meaning in context there.
        </p>
        <p>
          Sign in to use AI translation. The original article text stays in
          place while you read the result in the panel. If the panel stays
          closed, choose <strong>Open side panel</strong> from the toolbar
          popup.
        </p>
        <p>
          To close the panel, click the {SITE.name} toolbar icon and choose{' '}
          <strong>Close side panel</strong> in the popup. Previously looked-up
          words are underlined when highlighting is on. To hide them, turn off{' '}
          <strong>Highlight looked-up words</strong> in the same popup.
        </p>
      </section>
      <section aria-labelledby="account" className="space-y-4">
        <h2 id="account" className="text-xl font-semibold">
          Look up words on the website
        </h2>
        <p>
          In the Chrome Web Store extension, sign in from the toolbar popup to
          start reading. You can also use{' '}
          <Link href="/lookup">Word Lookup</Link> on the website. See{' '}
          <Link href="/help/explanation-language">Explanation language</Link>{' '}
          for the website’s language controls.
        </p>
      </section>
    </article>
  )
}
