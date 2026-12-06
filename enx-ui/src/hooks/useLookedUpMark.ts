'use client'

import { useSyncExternalStore } from 'react'

// ADR-095: the extension writes <html data-enx-looked-up="1"> on enx-ui pages
// once a lookup succeeds there. It is guide progress only, never account
// history.
const read = () =>
  document.documentElement.getAttribute('data-enx-looked-up') === '1'

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-enx-looked-up'],
  })
  return () => observer.disconnect()
}

export function useLookedUpMark(): boolean {
  return useSyncExternalStore(subscribe, read, () => false)
}
