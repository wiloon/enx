'use client'

import { useEffect, useState } from 'react'
import { extensionStatus, type StatusResult } from '@/lib/enxExtension'
import { extensionStatusSettled } from '@/lib/onboarding'

const same = (a: StatusResult | undefined, b: StatusResult) =>
  a?.installed === b.installed &&
  a?.isOnToolbar === b.isOnToolbar &&
  a?.requiresSignInForLearningMode === b.requiresSignInForLearningMode &&
  a?.shortcut?.bound === b.shortcut?.bound &&
  (a?.shortcut?.bound ? a.shortcut.key : undefined) ===
    (b.shortcut?.bound ? b.shortcut.key : undefined)

// ADR-047 Decision 2: /welcome asks the extension every couple of seconds
// while the page is visible, so installing or pinning ticks its step without
// a reload. Asks nothing while `enabled` is false, and stops once nothing it
// watches can change (see extensionStatusSettled). Undefined until the first
// answer.
//
// `live` (the finished view's status list, #873) trusts only `enx:status`
// answers, never the content script's stamp, which outlives a disabled
// extension, and keeps asking so disabling or re-enabling shows at once.
export function useExtensionStatusPoll({
  enabled = true,
  watchToolbar = true,
  watchShortcut = false,
  intervalMs = 2000,
  live = false,
  watchAccountRequirement = false,
}: {
  enabled?: boolean
  watchToolbar?: boolean
  watchShortcut?: boolean
  intervalMs?: number
  live?: boolean
  watchAccountRequirement?: boolean
} = {}): StatusResult | undefined {
  const [status, setStatus] = useState<{
    live: boolean
    result: StatusResult
  }>()

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const tick = async () => {
      if (document.visibilityState !== 'hidden') {
        const answer = await extensionStatus()
        if (cancelled) return
        // The content script's stamp (ADR-019) also proves the install.
        const next = {
          ...answer,
          installed:
            answer.installed ||
            (!live && Boolean(document.documentElement.dataset.enxExtension)),
        }
        setStatus((prev) =>
          prev?.live === live && same(prev.result, next)
            ? prev
            : { live, result: next }
        )
        if (
          !live &&
          !watchAccountRequirement &&
          extensionStatusSettled(next, watchToolbar, watchShortcut)
        )
          return
      }
      timer = setTimeout(tick, intervalMs)
    }
    void tick()

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [
    enabled,
    watchToolbar,
    watchShortcut,
    intervalMs,
    live,
    watchAccountRequirement,
  ])

  // An answer from the other mode is no answer for this one.
  return status?.live === live ? status.result : undefined
}
