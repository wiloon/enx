import { sanitizePageUrl } from '../pageReport'
import { createEventFilter } from './eventFilter'

// The JavaScript the build emits: entry and chunk files under assets/ (crxjs
// and Rollup name them `<name>-<8-char hash>.js`). A path must match exactly
// to keep its name in an event, so an unhashed name such as
// `assets/enx-secret-phrase.js` is not a build asset.
export const BUILD_ASSET_PATTERN =
  /^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.js$/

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
