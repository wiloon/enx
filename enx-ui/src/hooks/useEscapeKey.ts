'use client'

import { useEffect } from 'react'

// Calls onEscape when the user presses Escape, while the caller is mounted.
export function useEscapeKey(onEscape: () => void) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onEscape])
}
