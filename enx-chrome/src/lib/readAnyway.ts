// "Read anyway" (#1866): the popup's way past a not-english refusal. The offer
// is bound to the document that was refused, so the override covers one run
// on that document and nothing else. Pure rules; the popup supplies the tab.

import type { EnableFailureReason } from '@/lib/enableOutcome'

/** What the popup remembers about the refused document. */
export interface ReadAnywayOffer {
  tabId: number
  url: string
  token: string
}

/** The retry's proof that it targets the refused document. */
export interface ReadAnywayBypass {
  documentToken: string
}

/** The offer for a failed enable, or null: only `not-english` offers one. */
export function readAnywayOffer(
  tab: { id?: number; url?: string },
  response: { reason?: EnableFailureReason; documentToken?: string }
): ReadAnywayOffer | null {
  if (response.reason !== 'not-english') return null
  if (tab.id === undefined || !tab.url || !response.documentToken) return null
  return { tabId: tab.id, url: tab.url, token: response.documentToken }
}

/** The bypass to send, or undefined when the tab no longer shows the refused
 *  URL (the click then runs an ordinary enable, language rule included). */
export function readAnywayBypass(
  offer: ReadAnywayOffer,
  active: { id?: number; url?: string }
): ReadAnywayBypass | undefined {
  return active.id === offer.tabId && active.url === offer.url
    ? { documentToken: offer.token }
    : undefined
}
