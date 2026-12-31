import { hiddenThroughAncestor, isRenderedFrame } from './elementVisibility'
import type {
  ActivationDocumentScope,
  ActivationEvidence,
} from './learningModeActivation'
import type { DiscoverySelection, FrameSelection } from './siteAdapters'

// Correlate one resolver-selected document with Chrome's document id.
// The marker is correlation data only: it never authorizes learning mode,
// and a later discovery must not see it.

export const DOCUMENT_DISCOVERY_MARKER = 'data-enx-document-discovery'

export interface DiscoveredFrame {
  documentId: string
  frameId: number
  url: string
  token: string | null
  activation?: ActivationEvidence
}

export type DiscoveryFailure =
  'ineligible' | 'no-match' | 'ambiguous' | 'invalidated' | 'probe-rejected'

export type DiscoveryResult =
  | { ok: true; documentId: string; frameId: number }
  | { ok: false; reason: DiscoveryFailure }

export interface DiscoveryBrowser {
  probeFrames(): Promise<readonly DiscoveredFrame[]>
  connected(iframe: HTMLIFrameElement): boolean
  currentDocument(iframe: HTMLIFrameElement): Document | null
  hidden(iframe: HTMLIFrameElement): boolean
}

// Passed to chrome.scripting.executeScript. The attribute name is an argument
// because Chrome serializes the function without its module bindings.
export function readDocumentDiscoveryMarker(
  attribute: string,
  captureActivation?: boolean
): Pick<DiscoveredFrame, 'token' | 'url' | 'activation'> {
  const root = document.documentElement
  const marker = {
    token: root?.getAttribute(attribute) ?? null,
    url: location.href,
  }
  if (!captureActivation || !window.navigation) return marker

  const scope = globalThis as typeof globalThis & ActivationDocumentScope
  if (!scope.enxActivationNavigation) {
    const page = {
      document: Array.from(crypto.getRandomValues(new Uint32Array(4))).join(
        '-'
      ),
      navigation: 0,
    }
    const advance = () => {
      page.navigation++
    }
    window.navigation.addEventListener('navigate', advance)
    window.addEventListener('pagehide', advance)
    scope.enxActivationNavigation = page
  }
  return {
    ...marker,
    activation: {
      ...scope.enxActivationNavigation,
      owner: scope.enxActivationOwner?.() ?? null,
    },
  }
}

function isSameOriginHttp(iframe: HTMLIFrameElement, child: Document): boolean {
  let page: URL
  let frame: URL
  try {
    page = new URL(iframe.ownerDocument.URL)
    frame = new URL(child.URL)
  } catch {
    return false
  }
  if (frame.protocol !== 'http:' && frame.protocol !== 'https:') return false
  return page.origin === frame.origin
}

function currentDocument(iframe: HTMLIFrameElement): Document | null {
  try {
    return iframe.contentDocument
  } catch {
    return null
  }
}

// Inspect only documents embedded in the top page. Once chosen, a frame
// cannot be replaced within this activation, even by another eligible frame.
export async function selectSingleReadableFrame(
  page: Document,
  isReadable: (child: Document) => Promise<boolean>,
  isCurrent: () => boolean
): Promise<(() => DiscoverySelection) | undefined> {
  let selected: (() => DiscoverySelection) | undefined
  for (const iframe of page.querySelectorAll('iframe')) {
    if (!isCurrent()) return
    const child = currentDocument(iframe)
    if (!child || !isSameOriginHttp(iframe, child) || !isRenderedFrame(iframe)) continue
    const resolve = (): DiscoverySelection => ({
      eligible: true,
      selection: iframe.isConnected && currentDocument(iframe) === child && isRenderedFrame(iframe)
        ? { iframe, document: child }
        : null,
    })
    if (!(await isReadable(child)) || !resolve().selection) continue
    if (selected?.().selection) return
    selected = resolve
  }
  if (isCurrent() && selected?.().selection) return selected
}

export function domDiscoveryBrowser(
  probeFrames: DiscoveryBrowser['probeFrames']
): DiscoveryBrowser {
  return {
    probeFrames,
    connected: iframe => iframe.isConnected,
    currentDocument,
    hidden: hiddenThroughAncestor,
  }
}

export function matchesFrameSelection(
  selected: FrameSelection,
  resolve: () => DiscoverySelection,
  browser: DiscoveryBrowser
): boolean {
  const current = resolve()
  if (!current.eligible || current.selection === null) return false
  if (current.selection.iframe !== selected.iframe) return false
  if (current.selection.document !== selected.document) return false
  if (!browser.connected(selected.iframe)) return false
  if (browser.currentDocument(selected.iframe) !== selected.document) {
    return false
  }
  if (browser.hidden(selected.iframe)) return false
  return isSameOriginHttp(selected.iframe, selected.document)
}

function matchesToken(frames: readonly DiscoveredFrame[], token: string) {
  return frames.filter(
    frame =>
      frame.token === token &&
      frame.documentId.length > 0 &&
      Number.isInteger(frame.frameId)
  )
}

export async function discoverSelectedDocument(
  selected: FrameSelection,
  resolve: () => DiscoverySelection,
  browser: DiscoveryBrowser
): Promise<DiscoveryResult> {
  const root = selected.document.documentElement
  if (!root || !isSameOriginHttp(selected.iframe, selected.document)) {
    return { ok: false, reason: 'ineligible' }
  }

  const token = crypto.randomUUID()
  root.setAttribute(DOCUMENT_DISCOVERY_MARKER, token)
  try {
    let frames: readonly DiscoveredFrame[]
    try {
      const probed = await browser.probeFrames()
      if (!Array.isArray(probed)) return { ok: false, reason: 'probe-rejected' }
      frames = probed
    } catch {
      return { ok: false, reason: 'probe-rejected' }
    }
    const matches = matchesToken(frames, token)
    if (matches.length === 0) return { ok: false, reason: 'no-match' }
    if (matches.length !== 1) return { ok: false, reason: 'ambiguous' }
    if (
      root.getAttribute(DOCUMENT_DISCOVERY_MARKER) !== token ||
      !matchesFrameSelection(selected, resolve, browser)
    ) {
      return { ok: false, reason: 'invalidated' }
    }
    const match = matches[0]
    return { ok: true, documentId: match.documentId, frameId: match.frameId }
  } finally {
    if (root.getAttribute(DOCUMENT_DISCOVERY_MARKER) === token) {
      root.removeAttribute(DOCUMENT_DISCOVERY_MARKER)
    }
  }
}
