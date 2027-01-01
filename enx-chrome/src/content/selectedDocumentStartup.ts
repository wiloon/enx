import {
  discoverSelectedDocument,
  domDiscoveryBrowser,
  matchesFrameSelection,
} from '@/lib/documentDiscovery'
import type { DiscoverySelection } from '@/lib/siteAdapters'
import { retryContentReceiver } from '@/lib/enableLearningMode'
import { failed, type EnableOutcome } from '@/lib/enableOutcome'
import type { SelectedStartup, TargetLossEvidence } from '@/lib/learningModeActivation'
import { sendToBackgroundFromPage } from '@/lib/messaging'
import type { ContentRequest } from '@/lib/messageContract'
import type { LearningAccess } from '@/lib/learningAccess'

type DocumentTarget = { documentId: string; frameId: number }
type ChildOutcome = EnableOutcome & { access?: LearningAccess }

export function selectedDocumentStartup(
  startup: SelectedStartup,
  selection: DiscoverySelection['selection'],
  resolve: () => DiscoverySelection,
  isCurrent: () => boolean,
  onLoss: () => TargetLossEvidence | undefined,
  { retained, requireSignedIn = false }: { retained?: DocumentTarget; requireSignedIn?: boolean } = {}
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
  let target: DocumentTarget | undefined
  let cancelled = false
  let paused = false
  let unwatch: (() => void) | undefined
  const current = () => !cancelled && isCurrent() &&
    selection !== null && matchesFrameSelection(selection, resolve, browser)
  const relay = (documentId: string, message: ContentRequest) =>
    sendToBackgroundFromPage({
      type: 'relayExactDocument', ...origin, documentId, message,
    })
  const pause = (keepPopover = false) => {
    if (paused) return
    paused = true
    if (target) void relay(target.documentId, {
      action: 'cancelSelectedChild', startup, ...(keepPopover && { keepPopover }),
    })
  }
  const stop = (keepPopover = false) => {
    if (cancelled) return
    cancelled = true
    unwatch?.()
    pause(keepPopover)
  }
  const lose = () => cancelled ? undefined : onLoss()
  const recheck = () => {
    const valid = current()
    return { valid, targetLoss: valid ? undefined : lose() }
  }
  const check = () => recheck().valid
  return {
    activationId: startup.activationId,
    pause,
    stop,
    recheck,
    binding: () => ({ startup, selection, resolve, target }),
    relay,
    allows(candidate: SelectedStartup, documentId: string, frameId: number) {
      return !paused && candidate.activationId === startup.activationId &&
        candidate.topDocumentId === startup.topDocumentId &&
        candidate.generation === startup.generation &&
        target?.documentId === documentId && target.frameId === frameId && check()
    },
    async start(): Promise<ChildOutcome> {
      const missing = failed('no-article-node')
      if (!selection || !current()) return missing
      const observer = new MutationObserver(check)
      observer.observe(selection.iframe.ownerDocument, {
        subtree: true, childList: true, attributes: true,
      })
      selection.iframe.addEventListener('load', check)
      window.addEventListener('resize', check)
      window.addEventListener('pagehide', lose)
      window.navigation?.addEventListener('navigate', check)
      unwatch = () => {
        observer.disconnect()
        selection.iframe.removeEventListener('load', check)
        window.removeEventListener('resize', check)
        window.removeEventListener('pagehide', lose)
        window.navigation?.removeEventListener('navigate', check)
      }
      const found = await discoverSelectedDocument(selection, resolve, browser)
      if (!check() || !found.ok || found.frameId <= 0) return missing
      if (retained && (found.documentId !== retained.documentId || found.frameId !== retained.frameId)) {
        lose()
        return missing
      }
      target = found
      const { documentId } = found
      const send = () => check()
        ? relay(documentId, {
            action: 'startSelectedChild', startup, ...(requireSignedIn && { requireSignedIn }),
          })
        : Promise.resolve(undefined)
      const noReceiver = (reply: Awaited<ReturnType<typeof send>>) =>
        reply !== undefined && 'ok' in reply && !reply.ok && reply.reason === 'no-receiver'
      let reply = await send()
      if (check() && noReceiver(reply)) {
        const injected = await sendToBackgroundFromPage({
          type: 'injectExactDocument', ...origin, documentId,
        })
        if (!check()) return missing
        if (!('ok' in injected && injected.ok)) return failed('injection-blocked')
        reply = await retryContentReceiver(send, () => undefined, noReceiver)
      }
      if (!check()) return missing
      const outcome = reply && 'ok' in reply && reply.ok
        ? reply.reply as ChildOutcome | undefined
        : undefined
      if (outcome?.ok === true) return outcome
      return outcome?.ok === false ? outcome : failed('error')
    },
  }
}
