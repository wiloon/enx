import { sanitizePageUrl } from '../pageReport'
import { createEventFilter } from './eventFilter'

// The JavaScript the build emits under assets/: hash-only entry/chunk files
// (`vite.config.ts` sets entryFileNames/chunkFileNames to `assets/[hash].js`)
// plus crxjs's content-script loader, which keeps a fixed name prefix
// (`bootstrap.ts-loader-<8-char hash>.js`). The name part is that closed set;
// only the hash varies. A crafted sourceURL such as `assets/enx-secret-phrase.js`
// or `assets/enx-secret-phrase-Ab1_x9Zq.js` is not a build asset.
export const BUILD_ASSET_PATTERN =
  /^assets\/(?:[A-Za-z0-9_-]{8}|bootstrap\.ts-loader-[A-Za-z0-9_-]{8})\.js$/

export interface ChromeEventFilterOptions {
  /** This extension's id (chrome.runtime.id). */
  extensionId: string
  /** Matches the path (no leading slash) of a file the build emits. */
  assetPattern: RegExp
}

/**
 * The extension's binding of the shared event filter. An own-extension frame
 * keeps its filename only when it is a known build asset: a `sourceURL`
 * comment can put arbitrary text under the extension's own origin.
 */
export function createChromeEventFilter({
  extensionId,
  assetPattern,
}: ChromeEventFilterOptions) {
  const ownOrigin = `chrome-extension://${extensionId}/`

  function frameFilename(filename: string): string | null {
    if (filename.startsWith(ownOrigin)) {
      const path = filename.slice(ownOrigin.length).replace(/[?#].*$/s, '')
      return assetPattern.test(path) ? `${ownOrigin}${path}` : null
    }
    return sanitizePageUrl(filename)
  }

  const { beforeSend, beforeBreadcrumb } = createEventFilter({
    sanitizeUrl: sanitizePageUrl,
    routeMasks: [],
    frameFilename,
  })
  return { sanitizeEvent: beforeSend, beforeBreadcrumb }
}
