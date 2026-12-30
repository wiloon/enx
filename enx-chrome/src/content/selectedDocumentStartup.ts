import {
  discoverSelectedDocument,
  domDiscoveryBrowser,
  matchesFrameSelection,
} from '@/lib/documentDiscovery'
import type { DiscoverySelection } from '@/lib/siteAdapters'
import { retryContentReceiver } from '@/lib/enableLearningMode'
import { failed, type EnableOutcome } from '@/lib/enableOutcome'
import type { SelectedStartup } from '@/lib/learningModeActivation'
import { sendToBackgroundFromPage } from '@/lib/messaging'

export function selectedDocumentStartup(
  startup: SelectedStartup,
  selection: DiscoverySelection['selection'],
  resolve: () => DiscoverySelection,
  isCurrent: () => boolean
) {
  const origin = {
    originatingDocumentId: startup.topDocumentId,
    generation: startup.generation,
  }
  const browser = domDiscoveryBrowser(async () => {
    const reply = await sendToBackgroundFromPage({ type: 'probeDocumentDiscovery', ...origin })
    if ('ok' in reply && reply.ok && reply.originatingDocumentId === origin.originatingDocumentId) {
      return reply.frames
    }
    return []
  })
  let target: { documentId: string; frameId: number } | undefined
  let cancelled = false
  let unwatch: (() => void) | undefined
  const current = () => !cancelled && isCurrent() &&
    selection !== null && matchesFrameSelection(selection, resolve, browser)
  const relay = (documentId: string, action: 'startSelectedChild' | 'cancelSelectedChild') =>
    sendToBackgroundFromPage({
      type: 'relayExactDocument', ...origin, documentId, message: { action, startup },
    })
  const stop = () => {
    if (cancelled) return
    cancelled = true
    unwatch?.()
    if (target) void relay(target.documentId, 'cancelSelectedChild')
  }
  const check = () => {
    if (!current()) stop()
  }
  return {
    activationId: startup.activationId,
    stop,
    allows(candidate: SelectedStartup, documentId: string, frameId: number) {
      return candidate.activationId === startup.activationId &&
        candidate.topDocumentId === startup.topDocumentId &&
        candidate.generation === startup.generation &&
        target?.documentId === documentId && target.frameId === frameId && current()
    },
    async start(): Promise<EnableOutcome> {
      const missing = failed('no-article-node')
      if (!selection || !current()) return missing
      const observer = new MutationObserver(check)
      observer.observe(selection.iframe.ownerDocument, {
        subtree: true, childList: true, attributes: true,
      })
      selection.iframe.addEventListener('load', check)
      window.addEventListener('pagehide', stop)
      window.navigation?.addEventListener('navigate', stop)
      unwatch = () => {
        observer.disconnect()
        selection.iframe.removeEventListener('load', check)
        window.removeEventListener('pagehide', stop)
        window.navigation?.removeEventListener('navigate', stop)
      }
      try {
        const found = await discoverSelectedDocument(selection, resolve, browser)
        if (!current() || !found.ok || found.frameId <= 0) return missing
        target = found
        const { documentId } = found
        const send = () => current() ? relay(documentId, 'startSelectedChild') : Promise.resolve(undefined)
        const noReceiver = (reply: Awaited<ReturnType<typeof send>>) =>
          reply !== undefined && 'ok' in reply && !reply.ok && reply.reason === 'no-receiver'
        let reply = await send()
        if (current() && noReceiver(reply)) {
          const injected = await sendToBackgroundFromPage({
            type: 'injectExactDocument', ...origin, documentId,
          })
          if (!current()) return missing
          if (!('ok' in injected && injected.ok)) return failed('injection-blocked')
          reply = await retryContentReceiver(send, () => undefined, noReceiver)
        }
        if (!current()) return missing
        const outcome = reply && 'ok' in reply && reply.ok
          ? reply.reply as EnableOutcome | undefined
          : undefined
        if (outcome?.ok === true) return outcome
        return outcome?.ok === false ? outcome : failed('error')
      } finally {
        unwatch?.()
      }
    },
  }
}
