import type { Metadata } from 'next'
import Link from 'next/link'
import { currentEdition } from '@/lib/runtimeEnv'
import { SITE } from '@/lib/site'

export const metadata: Metadata = {
  title: `Install manually from a ZIP file — ${SITE.name}`,
}

export default function OfflineInstallPage() {
  if (currentEdition() === 'cn') return <p>Browser extension coming soon.</p>

  return (
    <article className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight">
          Install manually from a ZIP file
        </h1>
        <p className="text-lg text-muted-foreground">
          Use this method if you cannot access the Chrome Web Store. You need
          desktop Chrome and a downloaded extension ZIP.
        </p>
        <p>
          This loads {SITE.name} in Chrome without the store. For automatic
          updates,{' '}
          <Link href="/help/install">install from the Chrome Web Store</Link>{' '}
          when you can access it.
        </p>
      </header>
      <section aria-labelledby="download" className="space-y-4">
        <h2 id="download" className="text-xl font-semibold">
          1. Download the extension ZIP
        </h2>
        <p>
          <a href={SITE.githubUrl} target="_blank" rel="noopener noreferrer">
            Open the GitHub project
          </a>{' '}
          and choose <strong>Releases</strong>, or{' '}
          <a
            href={`${SITE.githubUrl}/releases`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open extension releases
          </a>{' '}
          directly.
        </p>
        <p>
          Find the newest extension release. Its title starts with {SITE.name}{' '}
          extension and its tag starts with <code>chrome-v</code>. Other
          releases may belong to the website or server.
        </p>
        <p>
          Expand <strong>Assets</strong> and download the attached extension ZIP
          named <code>catglish-&lt;version&gt;.zip</code>. For example, release{' '}
          <code>chrome-v0.8.0</code> attaches <code>catglish-0.8.0.zip</code>.
        </p>
        <p>
          This ZIP uses a fixed extension ID so the website can recognise the
          extension and it stays connected after updates.
        </p>
        <p>
          Do not install <code>catglish-&lt;version&gt;-webstore.zip</code>. It
          is only for uploading to the Chrome Web Store.
        </p>
        <p>
          Do not download <strong>Source code (zip)</strong>,{' '}
          <strong>Source code (tar.gz)</strong> or the <code>.sha256</code>{' '}
          checksum file as your installation package.
        </p>
      </section>
      <section aria-labelledby="extract" className="space-y-4">
        <h2 id="extract" className="text-xl font-semibold">
          2. Extract the ZIP
        </h2>
        <p>
          Extract all files into a permanent folder on your computer. Open the
          extracted folder and find <code>manifest.json</code>. If there is
          another folder inside, open it until you reach the folder containing
          that file.
        </p>
        <p>
          Keep the extracted folder in place after installation. Chrome loads
          the extension from that folder; moving or deleting it can stop the
          extension from working.
        </p>
      </section>
      <section aria-labelledby="load" className="space-y-4">
        <h2 id="load" className="text-xl font-semibold">
          3. Load it in Chrome
        </h2>
        <p>
          Open a new Chrome tab, type <code>chrome://extensions</code> into the
          address bar and press Enter.
        </p>
        <p>
          Turn on <strong>Developer mode</strong> in the top-right corner.
        </p>
        <p>
          Click Load unpacked, then select the extracted folder that directly
          contains <code>manifest.json</code>. Select the folder, not the ZIP
          file.
        </p>
        <p>
          Check that {SITE.name} appears on the Extensions page and is switched
          on. If Chrome cannot find the manifest, check that you extracted the
          ZIP and selected the correct folder.
        </p>
      </section>
      <section aria-labelledby="setup" className="space-y-4">
        <h2 id="setup" className="text-xl font-semibold">
          4. Finish setup in Welcome
        </h2>
        <p>
          With the extension enabled in Chrome, open Welcome to finish setup.
        </p>
        <p>
          {/* /welcome follows the UI language choice: a plain anchor loads
              its own document. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/welcome">Continue setup</a> ·{' '}
          <Link href="/help/get-started">Read the getting-started guide</Link>
        </p>
      </section>
      <section aria-labelledby="updates" className="space-y-4">
        <h2 id="updates" className="text-xl font-semibold">
          Updating a manual installation
        </h2>
        <p>
          Manually installed extensions do not update automatically from the
          Chrome Web Store. Download and extract the newer installation ZIP from
          Releases using the download step above.
        </p>
        <p>
          Open <code>chrome://extensions</code> and check the extension ID on
          the {SITE.name} card before updating. Compare it with{' '}
          <code>{SITE.chromeExtensionId}</code>.
        </p>
        <div className="space-y-2">
          <h3 className="font-semibold">If the ID matches</h3>
          <p>
            Replace the files in the same folder, then click{' '}
            <strong>Reload</strong> on the extension card.
          </p>
        </div>
        <div className="space-y-2">
          <h3 className="font-semibold">If the ID is different</h3>
          <p>
            A different ID is common with version 0.7.0 or earlier. Follow these
            steps for a one-time upgrade.
          </p>
          <ol className="list-decimal space-y-3 pl-5">
            <li>
              Before removing anything, note the local settings you want to
              keep. Some, such as hover sentence translation, return to their
              defaults when the ID changes.
            </li>
            <li>
              Replace the files and click <strong>Reload</strong> as above. If
              Chrome shows two entries, keep the one with the ID above and
              remove the other. If that ID is missing, click{' '}
              <strong>Load unpacked</strong> and select the folder with the new
              files.
            </li>
            <li>
              Refresh Welcome. If it still cannot connect and the correct ID is
              present, remove that entry. Click <strong>Load unpacked</strong>,
              select the new folder and refresh Welcome again.
            </li>
            <li>Reapply any settings that were reset.</li>
          </ol>
        </div>
        <p>Refresh the article tabs where you use {SITE.name}.</p>
        <p>
          A work or school browser may prevent Developer mode or manual
          installation. If those controls are unavailable, contact your browser
          administrator.
        </p>
      </section>
    </article>
  )
}
