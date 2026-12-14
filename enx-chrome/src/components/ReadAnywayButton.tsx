import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import {
  enableLearningModeOnTab,
  type EnxRunResponse,
} from '@/lib/enableLearningMode'
import {
  readAnywayBypass,
  readAnywayOffer,
  type ReadAnywayOffer,
} from '@/lib/readAnyway'
import {
  errorAtom,
  learningModeRevisionAtom,
  readAnywayOfferAtom,
} from '@/store/atoms'

type ActiveTab = { id: number; url?: string }

/** The popup's secondary-action button style. */
export const actionClass =
  'rounded-lg border border-brand/40 px-2.5 py-1 text-xs font-medium text-brand transition hover:bg-brand-muted active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50'

const UNAVAILABLE ="Couldn't turn on Catglish"

/**
 * Under a not-english error: runs learning mode on the tab again, language
 * check skipped (#1866). Sends the bypass only while the active tab still
 * shows the refused URL; otherwise it is an ordinary enable. The result goes
 * to `onResult`, which owns the error line.
 */
export default function ReadAnywayButton({
  offer,
  onResult,
}: {
  offer: ReadAnywayOffer
  onResult: (tab: ActiveTab, response: EnxRunResponse) => void
}) {
  const [busy, setBusy] = useState(false)
  const click = async () => {
    setBusy(true)
    let active: ActiveTab = { id: offer.tabId }
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      })
      if (!tab?.id) throw new Error('No active tab found')
      active = { id: tab.id, url: tab.url }
      onResult(
        active,
        await enableLearningModeOnTab(tab.id, readAnywayBypass(offer, active))
      )
    } catch (e) {
      onResult(active, {
        success: false,
        error: e instanceof Error ? e.message : UNAVAILABLE,
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void click()}
      className={`mt-1.5 ${actionClass}`}
    >
      Read anyway
    </button>
  )
}

/** The popup's own error area (signed-in body, anonymous sign-in card): the
 *  button shows under the current error while an offer stands. */
export function PopupReadAnyway({
  onFailure,
}: {
  onFailure?: (tab: ActiveTab, response: EnxRunResponse) => void
}) {
  const offer = useAtomValue(readAnywayOfferAtom)
  const setOffer = useSetAtom(readAnywayOfferAtom)
  const error = useAtomValue(errorAtom)
  const setError = useSetAtom(errorAtom)
  const setRevision = useSetAtom(learningModeRevisionAtom)
  if (!offer || !error) return null
  return (
    <ReadAnywayButton
      offer={offer}
      onResult={(tab, response) => {
        if (response.success) {
          setError(null)
          setOffer(null)
          setRevision(n => n + 1)
          return
        }
        setError(response.error || UNAVAILABLE)
        setOffer(readAnywayOffer(tab, response))
        onFailure?.(tab, response)
      }}
    />
  )
}
